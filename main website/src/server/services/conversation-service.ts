import 'server-only'
import type {
  Conversation,
  ConversationKind,
  Message,
  MessageAttachment,
  MessageKind,
  Prisma,
} from '@/generated/prisma'
import type { SessionUser } from '@/lib/auth'
import { db, type DbClient } from '@/lib/db'
import { badRequest, forbidden, notFound } from '@/lib/errors'
import { enforceRateLimit } from '@/lib/rate-limit'
import { channels, publish } from '@/lib/realtime'
import { withTransaction } from './auth-service'
import { notify } from './notification-service'
import { notificationLink } from '@/lib/notification-links'

/**
 * Direct messaging: threads, messages, attachments and read state.
 *
 * Three rules shape this file.
 *
 *   * **Membership is a query predicate, never a JavaScript comparison.** Every
 *     read and write filters on `members: { some: { userId: actor.id } }` or on
 *     the `ConversationMember` row itself, so a non-participant's query returns
 *     nothing rather than returning a row that is then checked.
 *   * **A message is one transaction.** The row, the thread's `lastMessageAt`
 *     and every other member's `unreadCount` move together; a counter that can
 *     be written without the message it counts drifts within a day.
 *   * **Typing is never persisted.** It is a transient hint with a lifetime of
 *     seconds, so it only ever travels over the realtime bus. Storing it would
 *     create a per-keystroke write and a stale "still typing" row after a crash.
 */

const DEFAULT_PAGE_SIZE = 20
const MAX_PAGE_SIZE = 50
const MAX_BODY_LENGTH = 5_000
const MAX_ATTACHMENTS_PER_MESSAGE = 10

export interface PageInput {
  cursor?: string
  limit?: number
}

export interface CursorPage<T> {
  items: T[]
  nextCursor: string | null
}

function pageSize(limit: number | undefined): number {
  return Math.min(Math.max(limit ?? DEFAULT_PAGE_SIZE, 1), MAX_PAGE_SIZE)
}

export type MessageWithAttachments = Message & { attachments: MessageAttachment[] }

// ---------------------------------------------------------------------------
// Threads
// ---------------------------------------------------------------------------

/**
 * One direct thread per pair, in either direction. Sorting the two ids before
 * joining them is what makes the unique index on `dedupeKey` do the work — a
 * race between both people opening the thread at once loses at the database
 * rather than producing two half-populated conversations.
 */
export function directDedupeKey(a: string, b: string): string {
  return [a, b].sort().join(':')
}

export interface DirectConversationResult {
  conversation: Conversation
  created: boolean
}

export async function getOrCreateDirectConversation(
  actor: SessionUser,
  otherUserId: string,
  client: DbClient = db,
): Promise<DirectConversationResult> {
  if (otherUserId === actor.id) throw badRequest('You cannot message yourself.')

  // A block in either direction removes the other party from reach entirely,
  // so it is part of the predicate rather than a second round trip.
  const other = await client.user.findFirst({
    where: {
      id: otherUserId,
      deletedAt: null,
      status: { notIn: ['SUSPENDED', 'DEACTIVATED'] },
      blocksMade: { none: { blockedId: actor.id } },
      blocksReceived: { none: { blockerId: actor.id } },
    },
    // Privacy comes back with the user we already have to load, rather than a
    // second round trip for one boolean.
    select: { id: true, profile: { select: { isPrivate: true } } },
  })
  if (!other) throw notFound('That person cannot be messaged.')

  const dedupeKey = directDedupeKey(actor.id, other.id)
  const existing = await client.conversation.findUnique({ where: { dedupeKey } })
  if (existing) return { conversation: existing, created: false }

  // A private account only takes messages from people it has accepted.
  // Everyone else still gets a thread — silently dropping a message is worse
  // than filing it, because the sender has no way to tell — but it lands in
  // the recipient's requests tray rather than their inbox.
  //
  // Only the recipient's membership is flagged: the same thread is an ordinary
  // conversation for whoever opened it.
  const isRequest = other.profile?.isPrivate
    ? !(await areConnected(actor.id, other.id, client))
    : false

  try {
    const conversation = await client.conversation.create({
      data: {
        kind: 'DIRECT',
        dedupeKey,
        members: {
          create: [
            { userId: actor.id },
            { userId: other.id, isRequest },
          ],
        },
      },
    })
    return { conversation, created: true }
  } catch {
    // Lost the race against the other participant; their thread is ours too.
    const raced = await client.conversation.findUnique({ where: { dedupeKey } })
    if (!raced) throw notFound('That conversation could not be opened.')
    return { conversation: raced, created: false }
  }
}

/**
 * True when an accepted connection exists in either direction.
 *
 * Connection, not follow: following is one-sided and would let anyone into a
 * private inbox by pressing a button the owner never sees.
 */
async function areConnected(
  a: string,
  b: string,
  client: DbClient,
): Promise<boolean> {
  const row = await client.connection.findFirst({
    where: {
      status: 'ACCEPTED',
      OR: [
        { requesterId: a, addresseeId: b },
        { requesterId: b, addresseeId: a },
      ],
    },
    select: { id: true },
  })
  return row !== null
}

export interface ConversationAccess {
  id: string
  kind: ConversationKind
  memberIds: string[]
  mutedMemberIds: string[]
}

/**
 * Load a conversation the actor belongs to, or throw 404.
 *
 * Exported because `offer-service` posts into a thread and must enforce the
 * same membership rule; duplicating the predicate there is how the two drift.
 */
export async function requireParticipation(
  actor: SessionUser,
  conversationId: string,
  client: DbClient = db,
): Promise<ConversationAccess> {
  const conversation = await client.conversation.findFirst({
    where: { id: conversationId, members: { some: { userId: actor.id } } },
    select: {
      id: true,
      kind: true,
      members: { select: { userId: true, isMuted: true } },
    },
  })
  if (!conversation) throw notFound('Conversation not found.')

  return {
    id: conversation.id,
    kind: conversation.kind,
    memberIds: conversation.members.map((member) => member.userId),
    mutedMemberIds: conversation.members
      .filter((member) => member.isMuted)
      .map((member) => member.userId),
  }
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

export interface SendMessageInput {
  kind?: MessageKind
  body?: string | null
  assetIds?: string[]
  offerId?: string
}

interface CreateMessageInput {
  conversationId: string
  senderId: string
  kind: MessageKind
  body?: string | null
  offerId?: string | null
  assetIds?: string[]
}

/**
 * The write half of sending, without authorization or fan-out.
 *
 * Callers must already have proven membership. It exists so that a message
 * created as part of a larger contractual change — an offer, an acceptance —
 * commits or rolls back with that change instead of being posted separately.
 */
export async function createMessageInTransaction(
  tx: DbClient,
  input: CreateMessageInput,
): Promise<MessageWithAttachments> {
  const message = await tx.message.create({
    data: {
      conversationId: input.conversationId,
      senderId: input.senderId,
      kind: input.kind,
      body: input.body ?? null,
      offerId: input.offerId ?? null,
      attachments: input.assetIds?.length
        ? { create: input.assetIds.map((assetId) => ({ assetId })) }
        : undefined,
    },
    include: { attachments: true },
  })

  await tx.conversation.update({
    where: { id: input.conversationId },
    data: { lastMessageAt: message.createdAt },
  })

  // A new message un-archives the thread for everyone else: archiving means
  // "done with this for now", not "never show me this person again", and the
  // mute flag is the control for the latter.
  await tx.conversationMember.updateMany({
    where: { conversationId: input.conversationId, userId: { not: input.senderId } },
    data: { unreadCount: { increment: 1 }, isArchived: false },
  })

  return message
}

function messageFrame(message: MessageWithAttachments) {
  return {
    id: message.id,
    conversationId: message.conversationId,
    senderId: message.senderId,
    kind: message.kind,
    body: message.body,
    offerId: message.offerId,
    attachmentCount: message.attachments.length,
    createdAt: message.createdAt.toISOString(),
  }
}

export interface DeliverMessageOptions {
  recipientIds: string[]
  mutedMemberIds?: string[]
  senderName: string
  title?: string
}

/**
 * Announce a committed message. Called after the transaction, never inside it:
 * a realtime frame for a write that later rolls back is worse than a late one.
 */
export async function deliverMessage(
  message: MessageWithAttachments,
  options: DeliverMessageOptions,
  client: DbClient = db,
): Promise<void> {
  await publish(channels.conversation(message.conversationId), {
    type: 'message.created',
    id: message.id,
    data: messageFrame(message),
  })

  const muted = new Set(options.mutedMemberIds ?? [])
  for (const recipientId of options.recipientIds) {
    if (recipientId === message.senderId || muted.has(recipientId)) continue
    await notify(
      recipientId,
      {
        group: 'MESSAGES',
        type: 'message.received',
        title: options.title ?? `New message from ${options.senderName}`,
        body: message.body?.slice(0, 140) ?? undefined,
        linkUrl: notificationLink.conversation(message.conversationId),
        actorId: message.senderId,
        data: { conversationId: message.conversationId, messageId: message.id },
      },
      client,
    )
  }
}

export async function sendMessage(
  actor: SessionUser,
  conversationId: string,
  input: SendMessageInput,
  client: DbClient = db,
): Promise<MessageWithAttachments> {
  await enforceRateLimit('message:send', actor.id)

  const kind: MessageKind = input.kind ?? (input.assetIds?.length ? 'ATTACHMENT' : 'TEXT')
  if (kind === 'SYSTEM') {
    throw forbidden('System messages are posted by the platform, not by people.')
  }
  if (kind === 'OFFER' && !input.offerId) {
    throw badRequest('An offer message must reference an offer.')
  }

  const body = input.body?.trim() || null
  if (body && body.length > MAX_BODY_LENGTH) {
    throw badRequest(`A message cannot be longer than ${MAX_BODY_LENGTH} characters.`)
  }


  const assetIds = [...new Set(input.assetIds ?? [])]
  if (assetIds.length > MAX_ATTACHMENTS_PER_MESSAGE) {
    throw badRequest(`A message can carry at most ${MAX_ATTACHMENTS_PER_MESSAGE} attachments.`)
  }
  if (!body && assetIds.length === 0 && kind !== 'OFFER') {
    throw badRequest('A message needs text or an attachment.')
  }

  const access = await requireParticipation(actor, conversationId, client)

  if (assetIds.length > 0) {
    // Ownership is the predicate: an asset id the sender does not own simply
    // does not come back, so a guessed id cannot be attached to a thread.
    const owned = await client.asset.findMany({
      where: { id: { in: assetIds }, ownerId: actor.id, status: { in: ['READY', 'PROCESSING'] } },
      select: { id: true },
    })
    if (owned.length !== assetIds.length) {
      throw notFound('One or more attachments were not found.')
    }
  }

  const message = await withTransaction(client, async (tx) => {
    const created = await createMessageInTransaction(tx, {
      conversationId: access.id,
      senderId: actor.id,
      kind,
      body,
      offerId: input.offerId ?? null,
      assetIds,
    })

    // Replying to a request accepts it, so the thread leaves the requests tray
    // the moment the recipient actually engages — asking for a separate Accept
    // press after they have already answered is a step for the database's
    // benefit rather than theirs.
    //
    // Inside the transaction, alongside the message: if the send fails, the
    // request must not end up accepted for a message that was never delivered.
    await acceptConversationRequest(actor, access.id, tx)

    return created
  })

  await deliverMessage(
    message,
    {
      recipientIds: access.memberIds,
      mutedMemberIds: access.mutedMemberIds,
      senderName: actor.displayName,
    },
    client,
  )

  return message
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

export interface ConversationParticipant {
  id: string
  handle: string
  displayName: string
}

export interface ConversationSummary {
  id: string
  kind: ConversationKind
  subject: string | null
  lastMessageAt: Date | null
  unreadCount: number
  isArchived: boolean
  isMuted: boolean
  projectId: string | null
  participants: ConversationParticipant[]
  lastMessage: {
    id: string
    kind: MessageKind
    body: string | null
    senderId: string
    createdAt: Date
  } | null
}

export interface ListConversationsInput extends PageInput {
  includeArchived?: boolean
  /**
   * Which tray to read. Defaults to the inbox — a caller that forgets this
   * should see the safe thing, not everything mixed together.
   */
  tray?: 'inbox' | 'requests'
}

export async function listConversations(
  actor: SessionUser,
  input: ListConversationsInput = {},
  client: DbClient = db,
): Promise<CursorPage<ConversationSummary>> {
  const take = pageSize(input.limit)

  // Paginating the membership rows rather than the conversations keeps the
  // viewer's own unread state on the same row as the thread, and makes the
  // "only mine" rule structural instead of a filter someone can forget.
  const rows = await client.conversationMember.findMany({
    where: {
      userId: actor.id,
      ...(input.includeArchived ? {} : { isArchived: false }),
      // The two trays are one query with this flag flipped, so a thread can
      // never appear in both or in neither.
      isRequest: input.tray === 'requests',
    },
    orderBy: [{ conversation: { lastMessageAt: 'desc' } }, { id: 'desc' }],
    take: take + 1,
    ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
    select: {
      id: true,
      unreadCount: true,
      isArchived: true,
      isMuted: true,
      conversation: {
        select: {
          id: true,
          kind: true,
          subject: true,
          lastMessageAt: true,
          project: { select: { id: true } },
          members: {
            select: {
              user: { select: { id: true, handle: true, displayName: true } },
            },
          },
          messages: {
            where: { deletedAt: null },
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { id: true, kind: true, body: true, senderId: true, createdAt: true },
          },
        },
      },
    },
  })

  const page = rows.slice(0, take)
  return {
    items: page.map((row) => ({
      id: row.conversation.id,
      kind: row.conversation.kind,
      subject: row.conversation.subject,
      lastMessageAt: row.conversation.lastMessageAt,
      unreadCount: row.unreadCount,
      isArchived: row.isArchived,
      isMuted: row.isMuted,
      projectId: row.conversation.project?.id ?? null,
      participants: row.conversation.members
        .map((member) => member.user)
        .filter((user) => user.id !== actor.id),
      lastMessage: row.conversation.messages[0] ?? null,
    })),
    nextCursor: rows.length > take ? (page.at(-1)?.id ?? null) : null,
  }
}

export async function listMessages(
  actor: SessionUser,
  conversationId: string,
  input: PageInput = {},
  client: DbClient = db,
): Promise<CursorPage<MessageWithAttachments>> {
  await requireParticipation(actor, conversationId, client)

  const take = pageSize(input.limit)
  const rows = await client.message.findMany({
    // The membership predicate is repeated here so the message query is safe on
    // its own terms, not only because the check above ran first.
    where: {
      conversationId,
      deletedAt: null,
      conversation: { members: { some: { userId: actor.id } } },
    },
    orderBy: { createdAt: 'desc' },
    take: take + 1,
    ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
    include: { attachments: true },
  })

  const page = rows.slice(0, take)
  return {
    items: page,
    nextCursor: rows.length > take ? (page.at(-1)?.id ?? null) : null,
  }
}

// ---------------------------------------------------------------------------
// Per-member state
// ---------------------------------------------------------------------------

/**
 * `updateMany` scoped to the actor's own membership row is both the write and
 * the authorization: a zero count means there is no such row for this person.
 */
async function updateOwnMembership(
  actor: SessionUser,
  conversationId: string,
  data: Prisma.ConversationMemberUpdateManyMutationInput,
  client: DbClient,
): Promise<void> {
  const result = await client.conversationMember.updateMany({
    where: { conversationId, userId: actor.id },
    data,
  })
  if (result.count === 0) throw notFound('Conversation not found.')
}

/**
 * Move a request into the inbox.
 *
 * Called when the recipient replies, because replying is acceptance — asking
 * someone to press a separate Accept button after they have already answered
 * is a step that exists only for the database's benefit. Idempotent, so the
 * common case of replying to an ordinary thread costs one cheap update.
 */
export async function acceptConversationRequest(
  actor: SessionUser,
  conversationId: string,
  client: DbClient = db,
): Promise<void> {
  await client.conversationMember.updateMany({
    where: { conversationId, userId: actor.id, isRequest: true },
    data: { isRequest: false },
  })
}

export async function markRead(
  actor: SessionUser,
  conversationId: string,
  client: DbClient = db,
): Promise<void> {
  const readAt = new Date()
  await updateOwnMembership(actor, conversationId, { unreadCount: 0, lastReadAt: readAt }, client)

  await publish(channels.conversation(conversationId), {
    type: 'message.read',
    data: { conversationId, userId: actor.id, readAt: readAt.toISOString() },
  })
}

/**
 * Typing is realtime-only by design — see the file header. There is deliberately
 * no database write here, and adding one would be a regression.
 */
export async function setTyping(
  actor: SessionUser,
  conversationId: string,
  isTyping: boolean,
  client: DbClient = db,
): Promise<void> {
  const member = await client.conversationMember.findFirst({
    where: { conversationId, userId: actor.id },
    select: { id: true },
  })
  if (!member) throw notFound('Conversation not found.')

  await publish(channels.conversation(conversationId), {
    type: 'message.typing',
    data: {
      conversationId,
      userId: actor.id,
      displayName: actor.displayName,
      isTyping,
      at: new Date().toISOString(),
    },
  })
}

export async function archiveConversation(
  actor: SessionUser,
  conversationId: string,
  isArchived = true,
  client: DbClient = db,
): Promise<void> {
  await updateOwnMembership(actor, conversationId, { isArchived }, client)
}

export async function muteConversation(
  actor: SessionUser,
  conversationId: string,
  isMuted = true,
  client: DbClient = db,
): Promise<void> {
  await updateOwnMembership(actor, conversationId, { isMuted }, client)
}
