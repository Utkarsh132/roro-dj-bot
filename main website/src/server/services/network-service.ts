import 'server-only'
import type { Connection, ConnectionStatus, Prisma, SavedProducer } from '@/generated/prisma'
import type { SessionUser } from '@/lib/auth'
import { db, type DbClient } from '@/lib/db'
import { badRequest, conflict, forbidden, notFound } from '@/lib/errors'
import { enforceRateLimit } from '@/lib/rate-limit'
import { notify } from './notification-service'
import { withTransaction } from './auth-service'
import { notificationLink } from '@/lib/notification-links'

/**
 * The social graph: follows, connections, blocks and saved producers.
 *
 * Follows are one-directional and public. Connections are mutual and require
 * consent, which is why they are a small state machine rather than a boolean.
 * Blocks override both.
 *
 * `User.followerCount` and `User.followingCount` are denormalised, so every
 * write here moves the counter inside the same transaction as the row it
 * counts, and only when a row was actually created or removed — a repeated
 * follow must be a no-op, not a second increment.
 */

const DEFAULT_PAGE_SIZE = 24
const MAX_PAGE_SIZE = 100

export interface CursorPage<T> {
  items: T[]
  nextCursor: string | null
}

export interface PageInput {
  cursor?: string
  limit?: number
}

function pageSize(limit: number | undefined): number {
  return Math.min(Math.max(limit ?? DEFAULT_PAGE_SIZE, 1), MAX_PAGE_SIZE)
}

const personSelect = {
  id: true,
  handle: true,
  handleDisplay: true,
  displayName: true,
  role: true,
  followerCount: true,
  profile: { select: { tagline: true, avatarAssetId: true, city: true, country: true } },
} satisfies Prisma.UserSelect

export type PersonSummary = Prisma.UserGetPayload<{ select: typeof personSelect }>

// ---------------------------------------------------------------------------
// Blocks as a precondition
// ---------------------------------------------------------------------------

/** True when either party has blocked the other. Blocks are symmetric in effect. */
export async function isBlockedBetween(
  a: string,
  b: string,
  client: DbClient = db,
): Promise<boolean> {
  const block = await client.block.findFirst({
    where: {
      OR: [
        { blockerId: a, blockedId: b },
        { blockerId: b, blockedId: a },
      ],
    },
    select: { id: true },
  })
  return block !== null
}

async function requireInteractableTarget(
  actor: SessionUser,
  targetId: string,
  client: DbClient,
): Promise<{ id: string; displayName: string; handle: string }> {
  if (targetId === actor.id) throw badRequest('You cannot do that to your own account.')

  const target = await client.user.findFirst({
    where: {
      id: targetId,
      deletedAt: null,
      status: { notIn: ['SUSPENDED', 'DEACTIVATED'] },
      // A blocked pair cannot reach each other at all, so the target is
      // reported as missing rather than as refused.
      blocksMade: { none: { blockedId: actor.id } },
      blocksReceived: { none: { blockerId: actor.id } },
    },
    select: { id: true, displayName: true, handle: true },
  })
  if (!target) throw notFound('That account is not available.')
  return target
}

// ---------------------------------------------------------------------------
// Follows
// ---------------------------------------------------------------------------

export interface FollowResult {
  /** False when the follow already existed — the request is idempotent. */
  changed: boolean
  followerCount: number
}

export async function follow(
  actor: SessionUser,
  targetUserId: string,
  client: DbClient = db,
): Promise<FollowResult> {
  await enforceRateLimit('follow:toggle', actor.id)
  const target = await requireInteractableTarget(actor, targetUserId, client)

  const result = await withTransaction(client, async (tx) => {
    // `skipDuplicates` makes the unique index decide, so two concurrent follows
    // cannot both believe they created the row and both bump the counter.
    const created = await tx.follow.createMany({
      data: [{ followerId: actor.id, followingId: target.id }],
      skipDuplicates: true,
    })
    if (created.count === 0) {
      const current = await tx.user.findUnique({
        where: { id: target.id },
        select: { followerCount: true },
      })
      return { changed: false, followerCount: current?.followerCount ?? 0 }
    }

    const [updated] = await Promise.all([
      tx.user.update({
        where: { id: target.id },
        data: { followerCount: { increment: 1 } },
        select: { followerCount: true },
      }),
      tx.user.update({ where: { id: actor.id }, data: { followingCount: { increment: 1 } } }),
    ])
    return { changed: true, followerCount: updated.followerCount }
  })

  if (result.changed) {
    await notify(target.id, {
      group: 'SOCIAL',
      type: 'social.follow',
      title: `${actor.displayName} followed you`,
      linkUrl: notificationLink.profile(actor.handle),
      actorId: actor.id,
    })
  }

  return result
}

export async function unfollow(
  actor: SessionUser,
  targetUserId: string,
  client: DbClient = db,
): Promise<FollowResult> {
  await enforceRateLimit('follow:toggle', actor.id)

  return withTransaction(client, async (tx) => {
    const removed = await tx.follow.deleteMany({
      where: { followerId: actor.id, followingId: targetUserId },
    })
    if (removed.count === 0) {
      const current = await tx.user.findUnique({
        where: { id: targetUserId },
        select: { followerCount: true },
      })
      return { changed: false, followerCount: current?.followerCount ?? 0 }
    }

    const [updated] = await Promise.all([
      tx.user.update({
        where: { id: targetUserId },
        data: { followerCount: { decrement: 1 } },
        select: { followerCount: true },
      }),
      tx.user.update({ where: { id: actor.id }, data: { followingCount: { decrement: 1 } } }),
    ])
    return { changed: true, followerCount: updated.followerCount }
  })
}

export async function listFollowers(
  actor: SessionUser | null,
  userId: string,
  input: PageInput = {},
  client: DbClient = db,
): Promise<CursorPage<PersonSummary>> {
  const limit = pageSize(input.limit)
  const rows = await client.follow.findMany({
    where: {
      followingId: userId,
      follower: {
        deletedAt: null,
        status: { notIn: ['SUSPENDED', 'DEACTIVATED'] },
        ...(actor
          ? { blocksMade: { none: { blockedId: actor.id } }, blocksReceived: { none: { blockerId: actor.id } } }
          : {}),
      },
    },
    select: { id: true, follower: { select: personSelect } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
    ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
  })

  const hasMore = rows.length > limit
  const page = hasMore ? rows.slice(0, limit) : rows
  return {
    items: page.map((row) => row.follower),
    nextCursor: hasMore ? (page[page.length - 1]?.id ?? null) : null,
  }
}

export async function listFollowing(
  actor: SessionUser | null,
  userId: string,
  input: PageInput = {},
  client: DbClient = db,
): Promise<CursorPage<PersonSummary>> {
  const limit = pageSize(input.limit)
  const rows = await client.follow.findMany({
    where: {
      followerId: userId,
      following: {
        deletedAt: null,
        status: { notIn: ['SUSPENDED', 'DEACTIVATED'] },
        ...(actor
          ? { blocksMade: { none: { blockedId: actor.id } }, blocksReceived: { none: { blockerId: actor.id } } }
          : {}),
      },
    },
    select: { id: true, following: { select: personSelect } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
    ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
  })

  const hasMore = rows.length > limit
  const page = hasMore ? rows.slice(0, limit) : rows
  return {
    items: page.map((row) => row.following),
    nextCursor: hasMore ? (page[page.length - 1]?.id ?? null) : null,
  }
}

// ---------------------------------------------------------------------------
// Connections
// ---------------------------------------------------------------------------

export type ConnectionAction = 'SEND' | 'ACCEPT' | 'DECLINE' | 'WITHDRAW'
export type ConnectionRole = 'REQUESTER' | 'ADDRESSEE'

export interface ConnectionTransition {
  ok: boolean
  next?: ConnectionStatus
  reason?: string
}

/**
 * The whole connection state machine, as a pure function.
 *
 * `current` is null when the two accounts have no row yet. Keeping the rules
 * here rather than spread across four service functions is what makes them
 * checkable: only the addressee can accept or decline, only the requester can
 * withdraw, and neither side can re-send while a request is live or already
 * accepted.
 */
export function connectionTransition(
  current: ConnectionStatus | null,
  action: ConnectionAction,
  role: ConnectionRole,
): ConnectionTransition {
  switch (action) {
    case 'SEND':
      if (role !== 'REQUESTER') return { ok: false, reason: 'Only the sender can make a request.' }
      if (current === null || current === 'DECLINED' || current === 'WITHDRAWN') {
        return { ok: true, next: 'PENDING' }
      }
      return {
        ok: false,
        reason: current === 'ACCEPTED' ? 'You are already connected.' : 'A request is already pending.',
      }
    case 'ACCEPT':
      if (role !== 'ADDRESSEE') return { ok: false, reason: 'Only the recipient can accept a request.' }
      if (current === 'PENDING') return { ok: true, next: 'ACCEPTED' }
      return { ok: false, reason: 'There is no pending request to accept.' }
    case 'DECLINE':
      if (role !== 'ADDRESSEE') return { ok: false, reason: 'Only the recipient can decline a request.' }
      if (current === 'PENDING') return { ok: true, next: 'DECLINED' }
      return { ok: false, reason: 'There is no pending request to decline.' }
    case 'WITHDRAW':
      if (role !== 'REQUESTER') return { ok: false, reason: 'Only the sender can withdraw a request.' }
      if (current === 'PENDING') return { ok: true, next: 'WITHDRAWN' }
      return { ok: false, reason: 'There is no pending request to withdraw.' }
  }
}

/**
 * Send a connection request.
 *
 * A pending request in the opposite direction is accepted instead of being
 * refused: both people have now asked for the same thing, and making one of
 * them cancel first would be ceremony for its own sake.
 */
export async function sendConnectionRequest(
  actor: SessionUser,
  targetUserId: string,
  message: string | null = null,
  client: DbClient = db,
): Promise<Connection> {
  await enforceRateLimit('connection:request', actor.id)
  const target = await requireInteractableTarget(actor, targetUserId, client)

  const note = message?.trim().slice(0, 500) || null

  const reverse = await client.connection.findUnique({
    where: { requesterId_addresseeId: { requesterId: target.id, addresseeId: actor.id } },
  })
  if (reverse?.status === 'PENDING') return acceptConnection(actor, reverse.id, client)
  if (reverse?.status === 'ACCEPTED') throw conflict('You are already connected.')

  const existing = await client.connection.findUnique({
    where: { requesterId_addresseeId: { requesterId: actor.id, addresseeId: target.id } },
  })
  const transition = connectionTransition(existing?.status ?? null, 'SEND', 'REQUESTER')
  if (!transition.ok) throw conflict(transition.reason ?? 'That request cannot be sent.')

  const connection = existing
    ? await client.connection.update({
        where: { id: existing.id },
        data: { status: 'PENDING', message: note, respondedAt: null },
      })
    : await client.connection.create({
        data: { requesterId: actor.id, addresseeId: target.id, status: 'PENDING', message: note },
      })

  await notify(target.id, {
    group: 'SOCIAL',
    type: 'social.connection.requested',
    title: `${actor.displayName} wants to connect`,
    body: note ?? undefined,
    linkUrl: notificationLink.connectionRequests(),
    actorId: actor.id,
    email: {
      template: 'connectionRequest',
      data: {
        displayName: target.displayName,
        requesterName: actor.displayName,
        requesterHandle: actor.handle,
        connectionsUrl: '/network/requests',
      },
    },
  })

  return connection
}

async function respondToConnection(
  actor: SessionUser,
  connectionId: string,
  action: Extract<ConnectionAction, 'ACCEPT' | 'DECLINE' | 'WITHDRAW'>,
  client: DbClient,
): Promise<Connection> {
  // The predicate carries the membership check: a connection the actor is not
  // part of simply is not found.
  const connection = await client.connection.findFirst({
    where: { id: connectionId, OR: [{ requesterId: actor.id }, { addresseeId: actor.id }] },
  })
  if (!connection) throw notFound('That connection request no longer exists.')

  const role: ConnectionRole = connection.requesterId === actor.id ? 'REQUESTER' : 'ADDRESSEE'
  const transition = connectionTransition(connection.status, action, role)
  if (!transition.ok || !transition.next) {
    throw conflict(transition.reason ?? 'That request cannot be changed.')
  }

  const updated = await client.connection.update({
    where: { id: connection.id },
    data: { status: transition.next, respondedAt: new Date() },
  })

  if (transition.next === 'ACCEPTED') {
    await notify(connection.requesterId, {
      group: 'SOCIAL',
      type: 'social.connection.accepted',
      title: `${actor.displayName} accepted your connection request`,
      linkUrl: notificationLink.profile(actor.handle),
      actorId: actor.id,
    })
  }
  // A decline is deliberately not notified: telling someone they were turned
  // down invites a second attempt, and the requester can see the state.

  return updated
}

export async function acceptConnection(
  actor: SessionUser,
  connectionId: string,
  client: DbClient = db,
): Promise<Connection> {
  return respondToConnection(actor, connectionId, 'ACCEPT', client)
}

export async function declineConnection(
  actor: SessionUser,
  connectionId: string,
  client: DbClient = db,
): Promise<Connection> {
  return respondToConnection(actor, connectionId, 'DECLINE', client)
}

export async function withdrawConnection(
  actor: SessionUser,
  connectionId: string,
  client: DbClient = db,
): Promise<Connection> {
  return respondToConnection(actor, connectionId, 'WITHDRAW', client)
}

export interface ConnectionListItem {
  connectionId: string
  status: ConnectionStatus
  /** The other party, never the viewer. */
  person: PersonSummary
  direction: 'INCOMING' | 'OUTGOING'
  message: string | null
  createdAt: Date
}

export interface ListConnectionsInput extends PageInput {
  status?: ConnectionStatus
  direction?: 'INCOMING' | 'OUTGOING'
}

export async function listConnections(
  actor: SessionUser,
  input: ListConnectionsInput = {},
  client: DbClient = db,
): Promise<CursorPage<ConnectionListItem>> {
  const limit = pageSize(input.limit)
  const status = input.status ?? 'ACCEPTED'

  const membership: Prisma.ConnectionWhereInput[] =
    input.direction === 'INCOMING'
      ? [{ addresseeId: actor.id }]
      : input.direction === 'OUTGOING'
        ? [{ requesterId: actor.id }]
        : [{ requesterId: actor.id }, { addresseeId: actor.id }]

  const rows = await client.connection.findMany({
    where: { status, OR: membership },
    select: {
      id: true,
      status: true,
      message: true,
      createdAt: true,
      requesterId: true,
      requester: { select: personSelect },
      addressee: { select: personSelect },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
    ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
  })

  const hasMore = rows.length > limit
  const page = hasMore ? rows.slice(0, limit) : rows

  return {
    items: page.map((row) => ({
      connectionId: row.id,
      status: row.status,
      person: row.requesterId === actor.id ? row.addressee : row.requester,
      direction: row.requesterId === actor.id ? ('OUTGOING' as const) : ('INCOMING' as const),
      message: row.message,
      createdAt: row.createdAt,
    })),
    nextCursor: hasMore ? (page[page.length - 1]?.id ?? null) : null,
  }
}

/**
 * People connected to both `a` and `b`. Used to explain a recommendation, so it
 * returns the people rather than only a count — a number nobody can check is
 * exactly the kind of opaque signal this product is not supposed to ship.
 */
export async function mutualConnections(
  a: string,
  b: string,
  limit = 12,
  client: DbClient = db,
): Promise<PersonSummary[]> {
  const take = Math.min(Math.max(limit, 1), MAX_PAGE_SIZE)

  const connectedTo = async (userId: string): Promise<Set<string>> => {
    const rows = await client.connection.findMany({
      where: { status: 'ACCEPTED', OR: [{ requesterId: userId }, { addresseeId: userId }] },
      select: { requesterId: true, addresseeId: true },
      take: 1_000,
    })
    return new Set(rows.map((row) => (row.requesterId === userId ? row.addresseeId : row.requesterId)))
  }

  const [ofA, ofB] = await Promise.all([connectedTo(a), connectedTo(b)])
  const shared = [...ofA].filter((id) => ofB.has(id) && id !== a && id !== b)
  if (shared.length === 0) return []

  return client.user.findMany({
    where: { id: { in: shared.slice(0, take) }, deletedAt: null, status: { notIn: ['SUSPENDED', 'DEACTIVATED'] } },
    select: personSelect,
    take,
  })
}

// ---------------------------------------------------------------------------
// Blocks
// ---------------------------------------------------------------------------

export interface BlockResult {
  blocked: boolean
  followsRemoved: number
}

/**
 * Block an account.
 *
 * Blocking severs the graph in both directions in one transaction: the follows
 * are deleted, both counters are corrected, and any connection between the two
 * is cancelled. Leaving a stale follow behind would keep the blocked account in
 * a feed the blocker thought they had closed.
 */
export async function block(
  actor: SessionUser,
  targetUserId: string,
  reason: string | null = null,
  client: DbClient = db,
): Promise<BlockResult> {
  if (targetUserId === actor.id) throw badRequest('You cannot block your own account.')

  const target = await client.user.findFirst({
    where: { id: targetUserId, deletedAt: null },
    select: { id: true },
  })
  if (!target) throw notFound('That account is not available.')

  return withTransaction(client, async (tx) => {
    const created = await tx.block.createMany({
      data: [{ blockerId: actor.id, blockedId: target.id, reason: reason?.trim().slice(0, 500) || null }],
      skipDuplicates: true,
    })

    const outgoing = await tx.follow.deleteMany({ where: { followerId: actor.id, followingId: target.id } })
    const incoming = await tx.follow.deleteMany({ where: { followerId: target.id, followingId: actor.id } })

    if (outgoing.count > 0) {
      await tx.user.update({ where: { id: actor.id }, data: { followingCount: { decrement: 1 } } })
      await tx.user.update({ where: { id: target.id }, data: { followerCount: { decrement: 1 } } })
    }
    if (incoming.count > 0) {
      await tx.user.update({ where: { id: target.id }, data: { followingCount: { decrement: 1 } } })
      await tx.user.update({ where: { id: actor.id }, data: { followerCount: { decrement: 1 } } })
    }

    await tx.connection.updateMany({
      where: {
        status: { in: ['PENDING', 'ACCEPTED'] },
        OR: [
          { requesterId: actor.id, addresseeId: target.id },
          { requesterId: target.id, addresseeId: actor.id },
        ],
      },
      data: { status: 'WITHDRAWN', respondedAt: new Date() },
    })

    return { blocked: created.count > 0, followsRemoved: outgoing.count + incoming.count }
  })
}

export async function unblock(
  actor: SessionUser,
  targetUserId: string,
  client: DbClient = db,
): Promise<{ changed: boolean }> {
  const removed = await client.block.deleteMany({
    where: { blockerId: actor.id, blockedId: targetUserId },
  })
  return { changed: removed.count > 0 }
}

export async function listBlocked(
  actor: SessionUser,
  input: PageInput = {},
  client: DbClient = db,
): Promise<CursorPage<PersonSummary>> {
  const limit = pageSize(input.limit)
  const rows = await client.block.findMany({
    where: { blockerId: actor.id },
    select: { id: true, blocked: { select: personSelect } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
    ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
  })

  const hasMore = rows.length > limit
  const page = hasMore ? rows.slice(0, limit) : rows
  return {
    items: page.map((row) => row.blocked),
    nextCursor: hasMore ? (page[page.length - 1]?.id ?? null) : null,
  }
}

// ---------------------------------------------------------------------------
// Saved producers
// ---------------------------------------------------------------------------

export async function saveProducer(
  actor: SessionUser,
  producerId: string,
  note: string | null = null,
  client: DbClient = db,
): Promise<SavedProducer> {
  if (producerId === actor.id) throw badRequest('You cannot save your own account.')
  const target = await requireInteractableTarget(actor, producerId, client)

  return client.savedProducer.upsert({
    where: { userId_producerId: { userId: actor.id, producerId: target.id } },
    create: { userId: actor.id, producerId: target.id, note: note?.trim().slice(0, 500) || null },
    update: { note: note?.trim().slice(0, 500) || null },
  })
}

export async function unsaveProducer(
  actor: SessionUser,
  producerId: string,
  client: DbClient = db,
): Promise<{ changed: boolean }> {
  const removed = await client.savedProducer.deleteMany({
    where: { userId: actor.id, producerId },
  })
  return { changed: removed.count > 0 }
}

export async function listSavedProducers(
  actor: SessionUser,
  input: PageInput = {},
  client: DbClient = db,
): Promise<CursorPage<PersonSummary & { note: string | null }>> {
  const limit = pageSize(input.limit)
  const rows = await client.savedProducer.findMany({
    where: { userId: actor.id, producer: { deletedAt: null } },
    select: { id: true, note: true, producer: { select: personSelect } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
    ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
  })

  const hasMore = rows.length > limit
  const page = hasMore ? rows.slice(0, limit) : rows
  return {
    items: page.map((row) => ({ ...row.producer, note: row.note })),
    nextCursor: hasMore ? (page[page.length - 1]?.id ?? null) : null,
  }
}

/** Guard used by other services before letting two accounts interact. */
export async function assertNotBlocked(
  actorId: string,
  otherId: string,
  client: DbClient = db,
): Promise<void> {
  if (await isBlockedBetween(actorId, otherId, client)) {
    throw forbidden('That interaction is not available.')
  }
}
