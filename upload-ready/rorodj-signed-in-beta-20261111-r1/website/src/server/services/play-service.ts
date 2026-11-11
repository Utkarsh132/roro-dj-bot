import type { SessionUser } from '../../lib/auth'
import type { DbClient } from '../../lib/db'
import { badRequest, notFound } from '../../lib/errors'

/**
 * Play counting.
 *
 * A play is a claim about listening behaviour, and every claim is decided
 * server-side: a page load is not a play, a refresh loop is not ten plays, and
 * one enthusiastic listener cannot manufacture a chart position. Rejected
 * attempts are still written down with `isEligible=false` and a reason, so
 * manipulation shows up as data instead of vanishing.
 *
 * The rules live in `decidePlay` and `computeTrendingScore`, which are pure and
 * unit-tested — the database code below only supplies them with facts.
 */

// ---------------------------------------------------------------------------
// Eligibility rules
// ---------------------------------------------------------------------------

/** A play must represent real listening, not a click. */
export const PLAY_MIN_SECONDS = 30
/** Short tracks would otherwise be uncountable, so half the track also counts. */
export const PLAY_MIN_FRACTION = 0.5
/** One listener, one countable play per track per hour. */
export const PLAY_COOLDOWN_MS = 60 * 60 * 1000
/** Reported time is allowed to run slightly past the duration (timer drift). */
const PLAY_DURATION_TOLERANCE = 1.02
const EPSILON = 1e-6

export type PlayRejectReason = 'TOO_SHORT' | 'COOLDOWN' | 'INVALID_DURATION'

/**
 * How long this track must be listened to before a play counts: 30 seconds, or
 * half the track — whichever is smaller. An unknown duration falls back to the
 * strict 30 seconds rather than counting an unverifiable claim.
 */
export function requiredListenSeconds(trackDurationSeconds: number | null | undefined): number {
  if (
    trackDurationSeconds === null ||
    trackDurationSeconds === undefined ||
    !Number.isFinite(trackDurationSeconds) ||
    trackDurationSeconds <= 0
  ) {
    return PLAY_MIN_SECONDS
  }
  return Math.min(PLAY_MIN_SECONDS, trackDurationSeconds * PLAY_MIN_FRACTION)
}

export interface PlayDecisionInput {
  secondsPlayed: number
  trackDurationSeconds: number | null
  /** When this listener last had an eligible play of this track. */
  lastEligiblePlayAt: Date | null
  /** Whether this listener has ever had an eligible play of this track. */
  hasPriorEligiblePlay: boolean
  now?: Date
  cooldownMs?: number
}

export interface PlayDecision {
  isEligible: boolean
  isUnique: boolean
  rejectReason: PlayRejectReason | null
  /** Reported seconds after clamping to what the track can actually deliver. */
  secondsCounted: number
}

export function decidePlay(input: PlayDecisionInput): PlayDecision {
  const now = input.now ?? new Date()
  const cooldownMs = input.cooldownMs ?? PLAY_COOLDOWN_MS
  const duration = input.trackDurationSeconds

  if (!Number.isFinite(input.secondsPlayed) || input.secondsPlayed < 0) {
    return { isEligible: false, isUnique: false, rejectReason: 'INVALID_DURATION', secondsCounted: 0 }
  }

  // A client claiming 10 minutes on a 3 minute track is claiming nonsense; the
  // excess is discarded rather than trusted.
  const ceiling =
    duration !== null && Number.isFinite(duration) && duration > 0
      ? duration * PLAY_DURATION_TOLERANCE
      : Number.POSITIVE_INFINITY
  const secondsCounted = Math.min(input.secondsPlayed, ceiling)

  if (secondsCounted + EPSILON < requiredListenSeconds(duration)) {
    return { isEligible: false, isUnique: false, rejectReason: 'TOO_SHORT', secondsCounted }
  }

  if (
    input.lastEligiblePlayAt &&
    now.getTime() - input.lastEligiblePlayAt.getTime() < cooldownMs
  ) {
    return { isEligible: false, isUnique: false, rejectReason: 'COOLDOWN', secondsCounted }
  }

  return {
    isEligible: true,
    // Unique means the listener's first-ever eligible play, not their first today.
    isUnique: !input.hasPriorEligiblePlay,
    rejectReason: null,
    secondsCounted,
  }
}

// ---------------------------------------------------------------------------
// Recording
// ---------------------------------------------------------------------------

export interface RecordPlayInput {
  trackId: string
  /**
   * Stable pseudonymous listener identity — `visitorKey()` from `@/lib/auth`.
   * Raw IP addresses are rejected here and never reach the database.
   */
  listenerKey: string
  secondsPlayed: number
  source?: string | null
  countryCode?: string | null
}

export interface RecordPlayResult {
  playId: string
  isEligible: boolean
  isUnique: boolean
  rejectReason: PlayRejectReason | null
}

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/
const IPV6 = /^[0-9a-f]{0,4}(:[0-9a-f]{0,4}){2,7}$/i

/**
 * Record a play attempt. Tracks that are not publicly listenable, listeners
 * inside the cooldown window and listens that were too short all still produce
 * a row — only the counters are protected.
 */
export async function recordPlay(
  actor: SessionUser | null,
  input: RecordPlayInput,
  client?: DbClient,
): Promise<RecordPlayResult> {
  const listenerKey = input.listenerKey?.trim() ?? ''
  if (listenerKey.length === 0 || listenerKey.length > 128) {
    throw badRequest('A listener key is required.')
  }
  if (IPV4.test(listenerKey) || IPV6.test(listenerKey)) {
    // The caller must pseudonymise before calling; storing the raw address here
    // would turn an analytics table into a log of who listened from where.
    throw badRequest('The listener key must be pseudonymised before it is recorded.')
  }
  if (!Number.isFinite(input.secondsPlayed) || input.secondsPlayed < 0) {
    throw badRequest('Reported listening time is not a valid duration.')
  }

  const countryCode =
    input.countryCode && /^[A-Za-z]{2}$/.test(input.countryCode)
      ? input.countryCode.toUpperCase()
      : null

  const db = await resolveClient(client)

  return runInTransaction(db, async (tx) => {
    // Unlisted tracks are still playable by anyone holding the link; drafts,
    // archived and taken-down tracks are not countable at all.
    const track = await tx.track.findFirst({
      where: { id: input.trackId, deletedAt: null, status: { in: ['PUBLISHED', 'UNLISTED'] } },
      select: { id: true, durationSeconds: true },
    })
    if (!track) throw notFound('Track not found.')

    // Read inside the transaction so the dedupe check and the counter increment
    // see the same snapshot; two racing requests cannot both look like a first.
    const prior = await tx.play.findFirst({
      where: { trackId: track.id, listenerKey, isEligible: true },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    })

    const decision = decidePlay({
      secondsPlayed: input.secondsPlayed,
      trackDurationSeconds: track.durationSeconds,
      lastEligiblePlayAt: prior?.createdAt ?? null,
      hasPriorEligiblePlay: prior !== null,
    })

    const play = await tx.play.create({
      data: {
        trackId: track.id,
        userId: actor?.id ?? null,
        listenerKey,
        secondsPlayed: decision.secondsCounted,
        isEligible: decision.isEligible,
        isUnique: decision.isUnique,
        rejectReason: decision.rejectReason,
        source: input.source?.slice(0, 64) ?? null,
        countryCode,
      },
      select: { id: true },
    })

    if (decision.isEligible) {
      // Same transaction as the Play row, so the counter can never drift from
      // the rows it counts.
      await tx.track.update({
        where: { id: track.id },
        data: {
          playCount: { increment: 1 },
          ...(decision.isUnique ? { uniquePlays: { increment: 1 } } : {}),
        },
      })
    }

    return {
      playId: play.id,
      isEligible: decision.isEligible,
      isUnique: decision.isUnique,
      rejectReason: decision.rejectReason,
    }
  })
}

// ---------------------------------------------------------------------------
// Trending
// ---------------------------------------------------------------------------

/** Activity from ~3 days ago carries half the weight of activity from now. */
export const TRENDING_HALF_LIFE_HOURS = 72
/** A purchase is a far stronger signal than a play, and much harder to fake. */
export const TRENDING_WEIGHTS = { play: 1, save: 4, purchase: 12 } as const
/** No single listener can push a track more than this many plays' worth. */
export const TRENDING_MAX_PLAYS_PER_LISTENER = 3

export interface TrendingActivity {
  /** Eligible plays only — rejected attempts must never reach the score. */
  plays: ReadonlyArray<{ listenerKey: string; at: Date }>
  saves: ReadonlyArray<{ at: Date }>
  purchases: ReadonlyArray<{ at: Date }>
}

export interface TrendingOptions {
  now?: Date
  halfLifeHours?: number
  maxPlaysPerListener?: number
}

/**
 * Blend recent engagement into a decaying score.
 *
 * Two properties matter more than the exact weights. It decays, so a track has
 * to keep earning attention rather than accumulating it forever — this is not a
 * view counter. And each listener's contribution is capped, so a bot farm or a
 * devoted fan on repeat cannot outweigh genuine breadth of interest.
 */
export function computeTrendingScore(
  activity: TrendingActivity,
  options: TrendingOptions = {},
): number {
  const now = (options.now ?? new Date()).getTime()
  const halfLifeHours = options.halfLifeHours ?? TRENDING_HALF_LIFE_HOURS
  const maxPlaysPerListener = options.maxPlaysPerListener ?? TRENDING_MAX_PLAYS_PER_LISTENER

  const decay = (at: Date): number => {
    const ageHours = Math.max(0, (now - at.getTime()) / 3_600_000)
    return Math.pow(0.5, ageHours / halfLifeHours)
  }

  const byListener = new Map<string, Date[]>()
  for (const play of activity.plays) {
    const existing = byListener.get(play.listenerKey)
    if (existing) existing.push(play.at)
    else byListener.set(play.listenerKey, [play.at])
  }

  let score = 0
  for (const times of byListener.values()) {
    // Keep the listener's most recent plays: their strongest, and the ones a
    // manipulator would generate anyway.
    times.sort((a, b) => b.getTime() - a.getTime())
    for (const at of times.slice(0, maxPlaysPerListener)) {
      score += TRENDING_WEIGHTS.play * decay(at)
    }
  }

  for (const save of activity.saves) score += TRENDING_WEIGHTS.save * decay(save.at)
  for (const purchase of activity.purchases) score += TRENDING_WEIGHTS.purchase * decay(purchase.at)

  return Math.round(score * 1e6) / 1e6
}

// ---------------------------------------------------------------------------

/**
 * The Prisma client is loaded on demand so the eligibility and trending rules
 * above can be unit-tested without a database or a driver adapter.
 */
async function resolveClient(client?: DbClient): Promise<DbClient> {
  if (client) return client
  const { db } = await import('../../lib/db')
  return db
}

/** Prisma has no nested transactions: compose inside the caller's when given one. */
function runInTransaction<T>(client: DbClient, fn: (tx: DbClient) => Promise<T>): Promise<T> {
  return '$transaction' in client ? client.$transaction((tx) => fn(tx)) : fn(client)
}
