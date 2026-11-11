import 'server-only'
import { NotificationGroup, type Notification } from '@/generated/prisma'
import type { SessionUser } from '@/lib/auth'
import { db, Prisma, type DbClient } from '@/lib/db'
import { notFound } from '@/lib/errors'
import type { EmailTemplateData, EmailTemplateName } from '@/lib/email'
import { afterCommit } from '@/lib/transaction-hooks'
import { channels, publish } from '@/lib/realtime'
import { sendTemplatedEmail } from './email-service'

/**
 * Notifications.
 *
 * `notify` is the single entry point for telling a user something happened. It
 * commits its row and any email delivery job together. Realtime is a
 * post-commit hint; database rows remain the source for restoration.
 *
 * Reads and writes other than `notify` take a `SessionUser` and scope every
 * query by `userId` in the predicate itself, so a query cannot return or touch
 * someone else's row even if a route forgot to check.
 */

export const NOTIFICATION_GROUPS: readonly NotificationGroup[] = Object.values(NotificationGroup)

const DEFAULT_PAGE_SIZE = 20
const MAX_PAGE_SIZE = 100

export interface NotifyEmail<K extends EmailTemplateName = EmailTemplateName> {
  template: K
  data: EmailTemplateData[K]
}

export interface NotifyInput<K extends EmailTemplateName = EmailTemplateName> {
  group: NotificationGroup
  /** Stable machine-readable kind, e.g. `project.milestone.submitted`. */
  type: string
  title: string
  body?: string
  linkUrl?: string
  actorId?: string
  data?: Record<string, unknown>
  /** Optional email fan-out; suppression is decided by the email service. */
  email?: NotifyEmail<K>
}

export interface DeliveryDecision {
  inApp: boolean
  email: boolean
}

/**
 * Pure preference rule. A missing row means the user has never touched their
 * settings, and the schema defaults both channels to on.
 */
export function resolveDelivery(
  preference: { inApp: boolean; email: boolean } | null,
): DeliveryDecision {
  if (!preference) return { inApp: true, email: true }
  return { inApp: preference.inApp, email: preference.email }
}

/**
 * Create a notification for `userId`.
 *
 * Takes a user id rather than an actor because the caller is the system acting
 * on behalf of an event, not a user reading their own data — `actorId` records
 * who caused it. Returns null when the user has turned this group's in-app
 * notifications off.
 */
export async function notify<K extends EmailTemplateName>(
  userId: string,
  input: NotifyInput<K>,
  client: DbClient = db,
): Promise<Notification | null> {
  // In-app notification, email record and durable delivery job share a commit.
  const notification = '$transaction' in client
    ? await client.$transaction((tx) => recordNotification(userId, input, tx))
    : await recordNotification(userId, input, client)
  if (notification) afterCommit(client, () => announceNotification(notification))
  return notification
}

function announceNotification(notification: Notification): void {
  if (!notification) return
  void publish(channels.user(notification.userId), {
    type: 'notification.created', id: notification.id,
    data: { id: notification.id, group: notification.group, type: notification.type,
      title: notification.title, body: notification.body, linkUrl: notification.linkUrl,
      createdAt: notification.createdAt.toISOString() },
  }).catch(() => undefined)
}

async function recordNotification<K extends EmailTemplateName>(userId: string, input: NotifyInput<K>, client: DbClient): Promise<Notification | null> {
  const preference = await client.notificationPreference.findUnique({
    where: { userId_group: { userId, group: input.group } },
    select: { inApp: true, email: true },
  })
  const delivery = resolveDelivery(preference)

  let notification: Notification | null = null
  if (delivery.inApp) {
    notification = await client.notification.create({
      data: {
        userId,
        group: input.group,
        type: input.type,
        title: input.title,
        body: input.body ?? null,
        linkUrl: input.linkUrl ?? null,
        actorId: input.actorId ?? null,
        data: (input.data ?? undefined) as Prisma.InputJsonValue | undefined,
      },
    })
  }

  if (input.email) {
    const user = await client.user.findUnique({
      where: { id: userId },
      select: { email: true, deletedAt: true },
    })
    // The email service re-checks preferences and records suppression, so this
    // only skips addresses that cannot receive mail at all.
    if (user && !user.deletedAt) {
      await sendTemplatedEmail(
        { userId, email: user.email },
        input.email.template,
        input.email.data,
        client,
      )
    }
  }


  return notification
}

/** Fan a single notification out to many users. Used by the queue handler. */
export async function notifyMany<K extends EmailTemplateName>(
  userIds: string[],
  input: NotifyInput<K>,
  client: DbClient = db,
): Promise<number> {
  let created = 0
  for (const userId of new Set(userIds)) {
    const row = await notify(userId, input, client)
    if (row) created += 1
  }
  return created
}

export async function markRead(
  actor: SessionUser,
  notificationId: string,
  client: DbClient = db,
): Promise<void> {
  const updated = await client.notification.updateMany({
    where: { id: notificationId, userId: actor.id, readAt: null },
    data: { readAt: new Date() },
  })
  if (updated.count > 0) return

  // Either it is already read (idempotent success) or it is not theirs. A 404
  // rather than a 403 keeps the existence of another user's row secret.
  const own = await client.notification.findFirst({
    where: { id: notificationId, userId: actor.id },
    select: { id: true },
  })
  if (!own) throw notFound('Notification not found.')
}

export async function markAllRead(
  actor: SessionUser,
  group: NotificationGroup | undefined,
  client: DbClient = db,
): Promise<number> {
  const result = await client.notification.updateMany({
    where: { userId: actor.id, readAt: null, ...(group ? { group } : {}) },
    data: { readAt: new Date() },
  })
  return result.count
}

export interface UnreadCounts {
  total: number
  byGroup: Record<NotificationGroup, number>
}

/**
 * Unread counts per group and in total, straight from the database — the badge
 * in the header must never be an estimate or a cached guess.
 */
export async function getUnreadCounts(
  actor: SessionUser,
  client: DbClient = db,
): Promise<UnreadCounts> {
  const rows = await client.notification.groupBy({
    by: ['group'],
    where: { userId: actor.id, readAt: null },
    _count: { _all: true },
  })

  const byGroup = Object.fromEntries(
    NOTIFICATION_GROUPS.map((group) => [group, 0]),
  ) as Record<NotificationGroup, number>

  let total = 0
  for (const row of rows) {
    const count = row._count._all
    byGroup[row.group] = count
    total += count
  }

  return { total, byGroup }
}

export interface ListNotificationsInput {
  group?: NotificationGroup
  unreadOnly?: boolean
  /** Id of the last item from the previous page. */
  cursor?: string
  limit?: number
}

export interface NotificationPage {
  items: Notification[]
  nextCursor: string | null
}

export async function listNotifications(
  actor: SessionUser,
  input: ListNotificationsInput = {},
  client: DbClient = db,
): Promise<NotificationPage> {
  const limit = Math.min(Math.max(input.limit ?? DEFAULT_PAGE_SIZE, 1), MAX_PAGE_SIZE)

  const items = await client.notification.findMany({
    where: {
      userId: actor.id,
      ...(input.group ? { group: input.group } : {}),
      ...(input.unreadOnly ? { readAt: null } : {}),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    // Fetch one extra to learn whether another page exists without a count(*).
    take: limit + 1,
    ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
  })

  const hasMore = items.length > limit
  const page = hasMore ? items.slice(0, limit) : items
  return {
    items: page,
    nextCursor: hasMore ? (page[page.length - 1]?.id ?? null) : null,
  }
}

export interface NotificationPreferenceView {
  group: NotificationGroup
  inApp: boolean
  email: boolean
}

export async function getPreferences(
  actor: SessionUser,
  client: DbClient = db,
): Promise<NotificationPreferenceView[]> {
  const rows = await client.notificationPreference.findMany({
    where: { userId: actor.id },
    select: { group: true, inApp: true, email: true },
  })
  const byGroup = new Map(rows.map((row) => [row.group, row]))
  return NOTIFICATION_GROUPS.map(
    (group) => byGroup.get(group) ?? { group, inApp: true, email: true },
  )
}

export async function setPreference(
  actor: SessionUser,
  input: NotificationPreferenceView,
  client: DbClient = db,
): Promise<NotificationPreferenceView> {
  const row = await client.notificationPreference.upsert({
    where: { userId_group: { userId: actor.id, group: input.group } },
    create: { userId: actor.id, group: input.group, inApp: input.inApp, email: input.email },
    update: { inApp: input.inApp, email: input.email },
    select: { group: true, inApp: true, email: true },
  })
  return row
}
