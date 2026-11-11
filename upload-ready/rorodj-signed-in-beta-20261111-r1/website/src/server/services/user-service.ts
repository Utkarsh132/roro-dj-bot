import 'server-only'
import type { AccountStatus, Availability, BadgeKind, GemaStatus, Prisma, ProviderType, User, UserRole } from '@/generated/prisma'
import { isStaff, type SessionUser } from '@/lib/auth'
import { db, type DbClient } from '@/lib/db'
import { conflict, forbidden, notFound, validationFailed } from '@/lib/errors'
import { normalizeHandle } from '@/lib/handles'
import { indexEntity } from './search-service'
import { checkHandleAvailability, revokeSessions, withTransaction } from './auth-service'
import { announceSessionRevocation } from '@/lib/session-revocation'
import { afterCommit } from '@/lib/transaction-hooks'

/**
 * Accounts as other people see them, and as their owner administers them.
 *
 * Every read here is scoped by a database predicate rather than a check in
 * JavaScript afterwards: a blocked viewer's query cannot return the row at all,
 * so there is no branch left to forget. A profile that the viewer may not see
 * is reported as missing, because "this account exists but is hidden from you"
 * is itself information about the account.
 */

/**
 * Handles may change, but not on a loop: a name that moves weekly is a name
 * nobody can rely on, and rapid cycling is how impersonation gets set up.
 */
export const HANDLE_CHANGE_LIMIT = 3
export const HANDLE_CHANGE_WINDOW_DAYS = 90

/** Statuses whose profile is still a public page. */
const PUBLICLY_VISIBLE_STATUSES: readonly AccountStatus[] = ['ACTIVE', 'RESTRICTED', 'PENDING_VERIFICATION']

export interface PublicProfile {
  id: string
  handle: string
  handleDisplay: string
  displayName: string
  role: UserRole
  status: AccountStatus
  createdAt: Date
  followerCount: number
  followingCount: number
  trackCount: number
  badges: BadgeKind[]
  profile: {
    tagline: string | null
    bio: string | null
    city: string | null
    country: string | null
    timezone: string | null
    languages: string[]
    genres: string[]
    instruments: string[]
    skills: string[]
    /** Closed-set role keys — see lib/music-roles. */
    musicRoles: string[]
    gemaStatus: GemaStatus
    gemaIpiNumber: string | null
    avatarAssetId: string | null
    bannerAssetId: string | null
    featuredTrackId: string | null
    featuredServiceId: string | null
    storefrontTemplate: string
    accentColor: string
    availability: Availability
    availabilityNote: string | null
    availableFrom: Date | null
    availableUntil: Date | null
    responseTimeHours: number | null
    providerType: ProviderType
    socialLinks: Array<{ platform: string; url: string; position: number }>
  } | null
  /** Relationship of the viewer to this account, for rendering the actions. */
  viewer: {
    isSelf: boolean
    isFollowing: boolean
    isFollowedBy: boolean
    isConnected: boolean
    hasBlocked: boolean
  }
}

const profileInclude = {
  profile: { include: { socialLinks: { orderBy: { position: 'asc' } } } },
  badges: { select: { kind: true } },
} satisfies Prisma.UserInclude

/**
 * The predicate that hides an account from a viewer.
 *
 * Blocks are mutual for visibility: neither party sees the other's profile,
 * whichever of them pressed the button.
 */
function visibleUserWhere(viewerId: string | null): Prisma.UserWhereInput {
  return {
    deletedAt: null,
    ...(viewerId
      ? {
          blocksMade: { none: { blockedId: viewerId } },
          blocksReceived: { none: { blockerId: viewerId } },
        }
      : {}),
  }
}

/** Raw account row by handle, scoped to what the actor is allowed to see. */
export async function getByHandle(
  actor: SessionUser | null,
  handle: string,
  client: DbClient = db,
): Promise<User | null> {
  // Lookup uses the same normalisation as storage, so `@Nova.Sound` and
  // `novasound` resolve to the same account rather than a 404.
  const normalized = normalizeHandle(handle.replace(/^@/, ''))
  const user = await client.user.findFirst({
    where: { handle: normalized, ...visibleUserWhere(actor?.id ?? null) },
  })
  if (!user) return null

  const privileged = actor !== null && (actor.id === user.id || isStaff(actor))
  if (!privileged && !PUBLICLY_VISIBLE_STATUSES.includes(user.status)) return null
  return user
}

export async function getPublicProfile(
  actor: SessionUser | null,
  handle: string,
  client: DbClient = db,
): Promise<PublicProfile> {
  const normalized = normalizeHandle(handle.replace(/^@/, ''))
  const viewerId = actor?.id ?? null

  const user = await client.user.findFirst({
    where: { handle: normalized, ...visibleUserWhere(viewerId) },
    include: {
      ...profileInclude,
      ...(viewerId
        ? {
            followers: { where: { followerId: viewerId }, select: { id: true } },
            following: { where: { followingId: viewerId }, select: { id: true } },
            connectionsSent: {
              where: { addresseeId: viewerId, status: 'ACCEPTED' as const },
              select: { id: true },
            },
            connectionsReceived: {
              where: { requesterId: viewerId, status: 'ACCEPTED' as const },
              select: { id: true },
            },
            blocksReceived: { where: { blockerId: viewerId }, select: { id: true } },
          }
        : {}),
    },
  })

  if (!user) throw notFound('That profile does not exist.')

  const privileged = actor !== null && (actor.id === user.id || isStaff(actor))
  if (!privileged && !PUBLICLY_VISIBLE_STATUSES.includes(user.status)) {
    throw notFound('That profile does not exist.')
  }

  const related = user as typeof user & {
    followers?: Array<{ id: string }>
    following?: Array<{ id: string }>
    connectionsSent?: Array<{ id: string }>
    connectionsReceived?: Array<{ id: string }>
    blocksReceived?: Array<{ id: string }>
  }

  return {
    id: user.id,
    handle: user.handle,
    handleDisplay: user.handleDisplay,
    displayName: user.displayName,
    role: user.role,
    status: user.status,
    createdAt: user.createdAt,
    followerCount: user.followerCount,
    followingCount: user.followingCount,
    trackCount: user.trackCount,
    badges: user.badges.map((badge) => badge.kind),
    profile: user.profile
      ? {
          tagline: user.profile.tagline,
          bio: user.profile.bio,
          city: user.profile.city,
          country: user.profile.country,
          timezone: user.profile.timezone,
          languages: user.profile.languages,
          genres: user.profile.genres,
          instruments: user.profile.instruments,
          skills: user.profile.skills,
          musicRoles: user.profile.musicRoles,
          gemaStatus: user.profile.gemaStatus,
          gemaIpiNumber: user.profile.gemaIpiNumber,
          avatarAssetId: user.profile.avatarAssetId,
          bannerAssetId: user.profile.bannerAssetId,
          featuredTrackId: user.profile.featuredTrackId,
          featuredServiceId: user.profile.featuredServiceId,
          storefrontTemplate: user.profile.storefrontTemplate,
          accentColor: user.profile.accentColor,
          availability: user.profile.availability,
          availabilityNote: user.profile.availabilityNote,
          availableFrom: user.profile.availableFrom,
          availableUntil: user.profile.availableUntil,
          responseTimeHours: user.profile.responseTimeHours,
          providerType: user.profile.providerType,
          socialLinks: user.profile.socialLinks.map((link) => ({
            platform: link.platform,
            url: link.url,
            position: link.position,
          })),
        }
      : null,
    viewer: {
      isSelf: viewerId === user.id,
      isFollowing: (related.followers?.length ?? 0) > 0,
      isFollowedBy: (related.following?.length ?? 0) > 0,
      isConnected:
        (related.connectionsSent?.length ?? 0) + (related.connectionsReceived?.length ?? 0) > 0,
      hasBlocked: (related.blocksReceived?.length ?? 0) > 0,
    },
  }
}

// ---------------------------------------------------------------------------
// Handle changes
// ---------------------------------------------------------------------------

export interface ChangeHandleResult {
  user: User
  oldHandle: string
}

/**
 * Move an account to a new handle.
 *
 * The old handle is written to `HandleHistory` in the same transaction as the
 * change, which is what makes the release cooldown enforceable — and what lets
 * a later impersonation attempt be traced to a handle that was given up rather
 * than never used.
 */
export async function changeHandle(
  actor: SessionUser,
  newHandle: string,
  client: DbClient = db,
  now: Date = new Date(),
): Promise<ChangeHandleResult> {
  const current = await client.user.findUnique({
    where: { id: actor.id },
    select: { id: true, handle: true, deletedAt: true },
  })
  if (!current || current.deletedAt) throw notFound('Account not found.')

  const availability = await checkHandleAvailability(newHandle, actor.id, client, now)
  if (!availability.ok) {
    throw availability.rejection === 'INVALID'
      ? validationFailed({ handle: [availability.message ?? 'Invalid handle.'] })
      : conflict(availability.message ?? 'That handle is not available.')
  }
  if (availability.normalized === current.handle) {
    throw conflict('That is already your handle.')
  }

  const windowStart = new Date(now.getTime() - HANDLE_CHANGE_WINDOW_DAYS * 24 * 60 * 60 * 1000)
  const recentChanges = await client.handleHistory.count({
    where: { userId: actor.id, releasedAt: { gt: windowStart } },
  })
  if (recentChanges >= HANDLE_CHANGE_LIMIT) {
    throw conflict(
      `You can change your handle ${HANDLE_CHANGE_LIMIT} times every ${HANDLE_CHANGE_WINDOW_DAYS} days.`,
    )
  }

  const user = await withTransaction(client, async (tx) => {
    const updated = await tx.user.update({
      where: { id: actor.id },
      data: {
        handle: availability.normalized,
        handleDisplay: availability.display,
        handleConfusable: availability.confusable,
      },
    })
    await tx.handleHistory.create({
      data: { userId: actor.id, oldHandle: current.handle, newHandle: availability.normalized, releasedAt: now },
    })
    return updated
  })

  await indexEntity('PERSON', user.id, client)
  return { user, oldHandle: current.handle }
}

// ---------------------------------------------------------------------------
// Account settings
// ---------------------------------------------------------------------------

export interface UpdateAccountInput {
  displayName?: string
  role?: UserRole
}

/**
 * Update the account itself. Deliberately narrow: `staffRole` and `status` are
 * not addressable here at any privilege level, so no route can widen its own
 * powers by passing an extra field.
 */
export async function updateAccount(
  actor: SessionUser,
  input: UpdateAccountInput,
  client: DbClient = db,
): Promise<User> {
  const data: Prisma.UserUpdateInput = {}

  if (input.displayName !== undefined) {
    const displayName = input.displayName.trim()
    if (displayName.length < 2 || displayName.length > 80) {
      throw validationFailed({ displayName: ['Use between 2 and 80 characters.'] })
    }
    data.displayName = displayName
  }
  if (input.role !== undefined) data.role = input.role

  if (Object.keys(data).length === 0) {
    const unchanged = await client.user.findUnique({ where: { id: actor.id } })
    if (!unchanged) throw notFound('Account not found.')
    return unchanged
  }

  const updated = await client.user.update({ where: { id: actor.id }, data })
  await indexEntity('PERSON', updated.id, client)
  return updated
}

/**
 * Deactivate one's own account: the profile stops being public and every
 * session ends immediately. Rows are kept — orders, licences and messages other
 * people rely on are not the deactivating user's to delete.
 */
export async function deactivateAccount(
  actor: SessionUser,
  input: { reason?: string; expectedPasswordHash: string },
  client: DbClient = db,
): Promise<void> {
  await withTransaction(client, async (tx) => {
    const changed = await tx.user.updateMany({
      where: { id: actor.id, passwordHash: input.expectedPasswordHash, deletedAt: null,
        status: { notIn: ['SUSPENDED', 'DEACTIVATED'] } },
      data: {
        status: 'DEACTIVATED',
        statusReason: input.reason?.trim().slice(0, 500) || null,
      },
    })
    if (changed.count !== 1) throw forbidden('Your account credentials changed. Sign in again before deactivating your account.')
    await revokeSessions(actor.id, {}, tx)
  })

  await indexEntity('PERSON', actor.id, client)
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

export interface SessionSummary {
  id: string
  userAgent: string | null
  createdAt: Date
  lastUsedAt: Date
  expiresAt: Date
  isCurrent: boolean
}

/**
 * The user's own live sessions. `ipHash` is never returned: it is a keyed hash
 * kept for correlation, and echoing it back to a browser turns an internal
 * identifier into a tracking token.
 */
export async function listSessions(
  actor: SessionUser,
  currentSessionId: string | null = null,
  client: DbClient = db,
): Promise<SessionSummary[]> {
  const rows = await client.session.findMany({
    where: { userId: actor.id, revokedAt: null, expiresAt: { gt: new Date() } },
    select: { id: true, userAgent: true, createdAt: true, lastUsedAt: true, expiresAt: true },
    orderBy: { lastUsedAt: 'desc' },
  })
  return rows.map((row) => ({ ...row, isCurrent: row.id === currentSessionId }))
}

export async function revokeSession(
  actor: SessionUser,
  sessionId: string,
  client: DbClient = db,
): Promise<void> {
  // The predicate carries the ownership check, so this cannot end someone
  // else's session even if the id was guessed.
  const result = await client.session.updateMany({
    where: { id: sessionId, userId: actor.id, revokedAt: null },
    data: { revokedAt: new Date() },
  })
  if (result.count === 0) throw notFound('That session is no longer active.')
  afterCommit(client, () => announceSessionRevocation({ userId: actor.id, sessionId }))
}

/** End every session except the one making the request. */
export async function revokeOtherSessions(
  actor: SessionUser,
  currentSessionId: string,
  client: DbClient = db,
): Promise<number> {
  if (!currentSessionId) throw forbidden('A current session is required.')
  return revokeSessions(actor.id, { exceptSessionId: currentSessionId }, client)
}
