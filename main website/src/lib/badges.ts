import 'server-only'
import type { AccountStatus, Availability, BadgeKind, ProviderType } from '@/generated/prisma'
import type { SessionUser } from './auth'
import { db, type DbClient } from './db'
import { forbidden, notFound } from './errors'

/**
 * Badge criteria.
 *
 * Badges are the only reputation signal Roro renders as a claim about a person,
 * so every one of them is defined here, from data the platform can verify, and
 * nowhere else. Three rules hold for anything added to this file:
 *
 *   1. A badge is never purchasable, and never granted as a favour. The only
 *      inputs are recorded platform activity and staff verification.
 *   2. A badge that reports a self-declared fact says so in its description.
 *      "Professional" is a trading status the seller declares; it is not a Roro
 *      quality assessment, and the UI must render it with that wording.
 *   3. VERIFIED can never be derived from data the user controls — see below.
 *
 * `evaluateBadges` returns the evidence that justified each decision so a grant
 * can be audited and explained, and so the UI never has to invent a reason.
 */

export type BadgeGrantMode = 'AUTOMATIC' | 'STAFF_ONLY'

export interface BadgeCriterion {
  kind: BadgeKind
  label: string
  /** What the badge asserts, in the words the UI should use. */
  description: string
  /** The exact rule, so a user can check it against their own numbers. */
  criterion: string
  grant: BadgeGrantMode
}

/** Trailing window for the activity-based badges. */
export const BADGE_WINDOW_DAYS = 90

export const TOP_PRODUCER_THRESHOLDS = {
  windowDays: BADGE_WINDOW_DAYS,
  minCompletedOrders: 10,
  minAverageRating: 4.6,
  minRatingCount: 5,
  minResponseRate: 0.9,
  maxDisputeRate: 0.05,
} as const

export const NEW_PRODUCER_THRESHOLDS = {
  maxAccountAgeDays: 90,
  maxCompletedOrdersLifetime: 5,
} as const

export const BADGE_CRITERIA: Record<BadgeKind, BadgeCriterion> = {
  // VERIFIED is staff-granted only, and deliberately has no automatic path.
  //
  // Every signal a user can supply about their own identity — display name,
  // links, a connected social account, an uploaded document they also chose —
  // is self-declared, and a badge derived from self-declared data would tell a
  // buyer something the platform has not actually checked. So this badge is
  // written exclusively by `grantVerifiedBadge`, which requires a staff actor
  // acting on the CREATOR_VERIFICATION review workflow. `syncBadges` never
  // grants it and never revokes it.
  VERIFIED: {
    kind: 'VERIFIED',
    label: 'Verified',
    description:
      'Roro staff checked this person’s identity against documentation they provided. It says nothing about the quality of their work.',
    criterion:
      'Granted only by Roro staff after completing the identity verification review. It cannot be earned automatically, bought, or requested as a favour.',
    grant: 'STAFF_ONLY',
  },
  PROFESSIONAL_PROVIDER: {
    kind: 'PROFESSIONAL_PROVIDER',
    label: 'Professional seller',
    description:
      'This seller has declared that they sell in the course of a business. It is a legal trading status they declare and are responsible for — not a Roro assessment of their work.',
    criterion:
      'The account is active and its profile declares a professional (business) trading status.',
    grant: 'AUTOMATIC',
  },
  PRIVATE_PROVIDER: {
    kind: 'PRIVATE_PROVIDER',
    label: 'Private seller',
    description:
      'This seller has declared that they sell privately rather than as a business, so some consumer protections that apply to business sellers do not apply here.',
    criterion: 'The account is active and its profile declares a private trading status.',
    grant: 'AUTOMATIC',
  },
  TOP_PRODUCER: {
    kind: 'TOP_PRODUCER',
    label: 'Top producer',
    description:
      'Consistently strong delivery on Roro over the last three months, measured from completed paid work, buyer ratings, reply rate and disputes.',
    criterion: [
      `At least ${TOP_PRODUCER_THRESHOLDS.minCompletedOrders} completed paid engagements in the last ${TOP_PRODUCER_THRESHOLDS.windowDays} days`,
      `an average rating of at least ${TOP_PRODUCER_THRESHOLDS.minAverageRating.toFixed(1)} across at least ${TOP_PRODUCER_THRESHOLDS.minRatingCount} verified-purchase reviews in that window`,
      `a reply rate of at least ${Math.round(TOP_PRODUCER_THRESHOLDS.minResponseRate * 100)}% on new enquiries`,
      `and a dispute rate no higher than ${Math.round(TOP_PRODUCER_THRESHOLDS.maxDisputeRate * 100)}% of those engagements.`,
    ].join(', '),
    grant: 'AUTOMATIC',
  },
  NEW_PRODUCER: {
    kind: 'NEW_PRODUCER',
    label: 'New producer',
    description:
      'Recently joined Roro and has not built up a track record yet. It is context for buyers, not a warning.',
    criterion: `The account is less than ${NEW_PRODUCER_THRESHOLDS.maxAccountAgeDays} days old, sells on Roro, and has completed at most ${NEW_PRODUCER_THRESHOLDS.maxCompletedOrdersLifetime} paid engagements in total.`,
    grant: 'AUTOMATIC',
  },
  AVAILABLE_NOW: {
    kind: 'AVAILABLE_NOW',
    label: 'Available now',
    description:
      'This producer has set their status to available and is currently inside that window. It is their own declaration of capacity, not a guarantee of a reply.',
    criterion:
      'The account is active, sells on Roro, its availability is set to AVAILABLE, and today falls inside any from/until dates set on the profile.',
    grant: 'AUTOMATIC',
  },
}

/** Every badge a user can be granted without staff involvement. */
export const AUTOMATIC_BADGE_KINDS: readonly BadgeKind[] = (
  Object.values(BADGE_CRITERIA) as BadgeCriterion[]
)
  .filter((c) => c.grant === 'AUTOMATIC')
  .map((c) => c.kind)

// ---------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------

/**
 * Everything the criteria are allowed to look at. Collected once from the
 * database, then evaluated by a pure function, so the rules are unit-testable
 * at their exact boundaries without a database.
 */
export interface BadgeMetrics {
  userId: string
  now: Date
  accountCreatedAt: Date
  accountStatus: AccountStatus
  /** PRODUCER or BOTH — an artist-only account cannot earn seller badges. */
  isSeller: boolean
  providerType: ProviderType
  availability: Availability | null
  availableFrom: Date | null
  availableUntil: Date | null
  windowDays: number
  /** Completed paid engagements (licence sales + completed projects). */
  completedOrdersInWindow: number
  completedOrdersLifetime: number
  /** Null when there are no verified-purchase reviews to average. */
  averageRating: number | null
  ratingCount: number
  /** Enquiry threads opened in the window that the seller replied to. */
  repliedEnquiries: number
  receivedEnquiries: number
  disputesInWindow: number
}

export type BadgeEvidence = Record<string, string | number | boolean | null>

export interface BadgeEvaluation {
  kind: BadgeKind
  earned: boolean
  grant: BadgeGrantMode
  /** The numbers the decision was made from, snapshotted at evaluation time. */
  evidence: BadgeEvidence
  /** Plain-language reasons the badge was not earned. Empty when it was. */
  unmet: string[]
}

function daysBetween(from: Date, to: Date): number {
  return (to.getTime() - from.getTime()) / 86_400_000
}

function ratio(numerator: number, denominator: number): number | null {
  // Null, never zero: "no data" and "measured zero" must not look alike.
  if (denominator <= 0) return null
  return numerator / denominator
}

function round(value: number, places = 4): number {
  const factor = 10 ** places
  return Math.round(value * factor) / factor
}

/** Pure badge rules. Every threshold comparison lives here and nowhere else. */
export function evaluateBadgeMetrics(metrics: BadgeMetrics): BadgeEvaluation[] {
  const isActive = metrics.accountStatus === 'ACTIVE'
  const accountAgeDays = daysBetween(metrics.accountCreatedAt, metrics.now)
  const responseRate = ratio(metrics.repliedEnquiries, metrics.receivedEnquiries)
  const disputeRate = ratio(metrics.disputesInWindow, metrics.completedOrdersInWindow)

  const results: BadgeEvaluation[] = []

  // VERIFIED — never decided from data. Reported as unearned so the caller sees
  // the full badge set, and `syncBadges` skips it entirely.
  results.push({
    kind: 'VERIFIED',
    earned: false,
    grant: 'STAFF_ONLY',
    evidence: { source: 'staff-verification-workflow' },
    unmet: ['Granted only by Roro staff after an identity verification review.'],
  })

  {
    const unmet: string[] = []
    if (!isActive) unmet.push('The account is not active.')
    if (metrics.providerType !== 'PROFESSIONAL') unmet.push('The profile does not declare a professional trading status.')
    results.push({
      kind: 'PROFESSIONAL_PROVIDER',
      earned: unmet.length === 0,
      grant: 'AUTOMATIC',
      evidence: { providerType: metrics.providerType, accountStatus: metrics.accountStatus },
      unmet,
    })
  }

  {
    const unmet: string[] = []
    if (!isActive) unmet.push('The account is not active.')
    if (metrics.providerType !== 'PRIVATE') unmet.push('The profile does not declare a private trading status.')
    results.push({
      kind: 'PRIVATE_PROVIDER',
      earned: unmet.length === 0,
      grant: 'AUTOMATIC',
      evidence: { providerType: metrics.providerType, accountStatus: metrics.accountStatus },
      unmet,
    })
  }

  {
    const t = TOP_PRODUCER_THRESHOLDS
    const unmet: string[] = []
    if (!isActive) unmet.push('The account is not active.')
    if (!metrics.isSeller) unmet.push('The account does not sell on Roro.')
    if (metrics.completedOrdersInWindow < t.minCompletedOrders) {
      unmet.push(
        `${metrics.completedOrdersInWindow} completed engagements in the last ${metrics.windowDays} days; ${t.minCompletedOrders} are required.`,
      )
    }
    if (metrics.ratingCount < t.minRatingCount) {
      unmet.push(`${metrics.ratingCount} verified-purchase reviews; ${t.minRatingCount} are required.`)
    } else if (metrics.averageRating === null || metrics.averageRating < t.minAverageRating) {
      unmet.push(
        `Average rating ${metrics.averageRating === null ? 'unavailable' : metrics.averageRating.toFixed(2)}; ${t.minAverageRating} is required.`,
      )
    }
    if (responseRate === null) {
      unmet.push('No enquiries in the window, so a reply rate cannot be measured.')
    } else if (responseRate < t.minResponseRate) {
      unmet.push(`Reply rate ${Math.round(responseRate * 100)}%; ${Math.round(t.minResponseRate * 100)}% is required.`)
    }
    if (disputeRate !== null && disputeRate > t.maxDisputeRate) {
      unmet.push(`Dispute rate ${Math.round(disputeRate * 100)}%; the limit is ${Math.round(t.maxDisputeRate * 100)}%.`)
    }
    results.push({
      kind: 'TOP_PRODUCER',
      earned: unmet.length === 0,
      grant: 'AUTOMATIC',
      evidence: {
        windowDays: metrics.windowDays,
        completedOrders: metrics.completedOrdersInWindow,
        averageRating: metrics.averageRating === null ? null : round(metrics.averageRating, 2),
        ratingCount: metrics.ratingCount,
        responseRate: responseRate === null ? null : round(responseRate),
        repliedEnquiries: metrics.repliedEnquiries,
        receivedEnquiries: metrics.receivedEnquiries,
        disputeRate: disputeRate === null ? null : round(disputeRate),
        disputes: metrics.disputesInWindow,
      },
      unmet,
    })
  }

  {
    const t = NEW_PRODUCER_THRESHOLDS
    const unmet: string[] = []
    if (!isActive) unmet.push('The account is not active.')
    if (!metrics.isSeller) unmet.push('The account does not sell on Roro.')
    if (accountAgeDays > t.maxAccountAgeDays) {
      unmet.push(`The account is ${Math.floor(accountAgeDays)} days old; the limit is ${t.maxAccountAgeDays}.`)
    }
    if (metrics.completedOrdersLifetime > t.maxCompletedOrdersLifetime) {
      unmet.push(
        `${metrics.completedOrdersLifetime} completed engagements in total; the limit is ${t.maxCompletedOrdersLifetime}.`,
      )
    }
    results.push({
      kind: 'NEW_PRODUCER',
      earned: unmet.length === 0,
      grant: 'AUTOMATIC',
      evidence: {
        accountAgeDays: Math.floor(accountAgeDays),
        completedOrdersLifetime: metrics.completedOrdersLifetime,
      },
      unmet,
    })
  }

  {
    const unmet: string[] = []
    if (!isActive) unmet.push('The account is not active.')
    if (!metrics.isSeller) unmet.push('The account does not sell on Roro.')
    if (metrics.availability !== 'AVAILABLE') {
      unmet.push(`Availability is set to ${metrics.availability ?? 'unset'}.`)
    }
    if (metrics.availableFrom && metrics.availableFrom.getTime() > metrics.now.getTime()) {
      unmet.push('The declared availability window has not started yet.')
    }
    if (metrics.availableUntil && metrics.availableUntil.getTime() < metrics.now.getTime()) {
      unmet.push('The declared availability window has ended.')
    }
    results.push({
      kind: 'AVAILABLE_NOW',
      earned: unmet.length === 0,
      grant: 'AUTOMATIC',
      evidence: {
        availability: metrics.availability,
        availableFrom: metrics.availableFrom?.toISOString() ?? null,
        availableUntil: metrics.availableUntil?.toISOString() ?? null,
      },
      unmet,
    })
  }

  return results
}

// ---------------------------------------------------------------------------
// Data collection
// ---------------------------------------------------------------------------

/**
 * Read every number the criteria need. Counts come from the tables that record
 * the underlying events rather than from denormalised counters, because a
 * counter can drift and a badge must not.
 */
export async function collectBadgeMetrics(
  userId: string,
  client: DbClient = db,
  now: Date = new Date(),
): Promise<BadgeMetrics> {
  const windowStart = new Date(now.getTime() - BADGE_WINDOW_DAYS * 86_400_000)

  const user = await client.user.findFirst({
    where: { id: userId, deletedAt: null },
    select: {
      id: true,
      role: true,
      status: true,
      createdAt: true,
      profile: {
        select: {
          providerType: true,
          availability: true,
          availableFrom: true,
          availableUntil: true,
        },
      },
    },
  })
  if (!user) throw notFound('That account does not exist.')

  const [
    licenceSalesInWindow,
    licenceSalesLifetime,
    projectsInWindow,
    projectsLifetime,
    reviews,
    receivedEnquiries,
    repliedEnquiries,
    disputesInWindow,
  ] = await Promise.all([
    client.orderItem.count({
      where: { sellerId: userId, order: { status: 'COMPLETED', completedAt: { gte: windowStart, lte: now } } },
    }),
    client.orderItem.count({ where: { sellerId: userId, order: { status: 'COMPLETED' } } }),
    client.project.count({
      where: { providerId: userId, status: 'COMPLETED', completedAt: { gte: windowStart, lte: now } },
    }),
    client.project.count({ where: { providerId: userId, status: 'COMPLETED' } }),
    client.review.aggregate({
      where: {
        subjectId: userId,
        isHidden: false,
        // Only reviews tied to a completed paid engagement count, so ratings
        // cannot be inflated by accounts that never bought anything.
        isVerifiedPurchase: true,
        createdAt: { gte: windowStart, lte: now },
      },
      _avg: { rating: true },
      _count: { _all: true },
    }),
    client.conversation.count({
      where: {
        createdAt: { gte: windowStart, lte: now },
        members: { some: { userId } },
        messages: { some: { senderId: { not: userId } } },
      },
    }),
    client.conversation.count({
      where: {
        createdAt: { gte: windowStart, lte: now },
        members: { some: { userId } },
        AND: [{ messages: { some: { senderId: { not: userId } } } }, { messages: { some: { senderId: userId } } }],
      },
    }),
    client.dispute.count({
      where: {
        openedAt: { gte: windowStart, lte: now },
        OR: [{ order: { items: { some: { sellerId: userId } } } }, { project: { providerId: userId } }],
      },
    }),
  ])

  return {
    userId,
    now,
    accountCreatedAt: user.createdAt,
    accountStatus: user.status,
    isSeller: user.role === 'PRODUCER' || user.role === 'BOTH',
    providerType: user.profile?.providerType ?? 'NONE',
    availability: user.profile?.availability ?? null,
    availableFrom: user.profile?.availableFrom ?? null,
    availableUntil: user.profile?.availableUntil ?? null,
    windowDays: BADGE_WINDOW_DAYS,
    completedOrdersInWindow: licenceSalesInWindow + projectsInWindow,
    completedOrdersLifetime: licenceSalesLifetime + projectsLifetime,
    averageRating: reviews._avg.rating ?? null,
    ratingCount: reviews._count._all,
    repliedEnquiries,
    receivedEnquiries,
    disputesInWindow,
  }
}

/** Which badges this user currently earns, and the evidence for each verdict. */
export async function evaluateBadges(
  userId: string,
  client: DbClient = db,
  now: Date = new Date(),
): Promise<BadgeEvaluation[]> {
  return evaluateBadgeMetrics(await collectBadgeMetrics(userId, client, now))
}

// ---------------------------------------------------------------------------
// Reconciliation
// ---------------------------------------------------------------------------

export interface BadgeSyncResult {
  granted: BadgeKind[]
  revoked: BadgeKind[]
  unchanged: BadgeKind[]
  evaluations: BadgeEvaluation[]
}

/**
 * Reconcile stored badges with the criteria.
 *
 * Revocation matters as much as granting: a badge that is only ever added
 * becomes a claim about the past that reads as a claim about the present.
 * Staff-granted badges are left untouched — this job has no authority over them.
 */
export async function syncBadges(
  userId: string,
  client: DbClient = db,
  now: Date = new Date(),
): Promise<BadgeSyncResult> {
  const evaluations = await evaluateBadges(userId, client, now)
  const automatic = evaluations.filter((e) => e.grant === 'AUTOMATIC')

  const existing = await client.userBadge.findMany({
    where: { userId, kind: { in: automatic.map((e) => e.kind) } },
    select: { kind: true, expiresAt: true },
  })
  const held = new Map(existing.map((row) => [row.kind, row]))

  const granted: BadgeKind[] = []
  const revoked: BadgeKind[] = []
  const unchanged: BadgeKind[] = []

  for (const evaluation of automatic) {
    const current = held.get(evaluation.kind)
    const isHeld = current !== undefined && (current.expiresAt === null || current.expiresAt.getTime() > now.getTime())

    if (evaluation.earned) {
      await client.userBadge.upsert({
        where: { userId_kind: { userId, kind: evaluation.kind } },
        // grantedAt is left alone on update: the badge was first earned then,
        // and re-running the job must not reset a user's tenure.
        create: { userId, kind: evaluation.kind, evidence: evaluation.evidence, grantedAt: now },
        update: { evidence: evaluation.evidence, expiresAt: null },
      })
      if (isHeld) unchanged.push(evaluation.kind)
      else granted.push(evaluation.kind)
    } else if (current !== undefined) {
      await client.userBadge.delete({ where: { userId_kind: { userId, kind: evaluation.kind } } })
      revoked.push(evaluation.kind)
    }
  }

  return { granted, revoked, unchanged, evaluations }
}

// ---------------------------------------------------------------------------
// Staff-granted badges
// ---------------------------------------------------------------------------

/**
 * The only writer of VERIFIED. Requires a staff actor because the badge asserts
 * that a human checked documentation — nothing a user submits can substitute
 * for that, so there is deliberately no automatic path to this function.
 */
export async function grantVerifiedBadge(
  actor: SessionUser,
  userId: string,
  evidence: { reviewedBy: string; method: string; reference?: string },
  client: DbClient = db,
): Promise<void> {
  if (actor.staffRole === null) throw forbidden('Only Roro staff can grant the verified badge.')

  const snapshot: BadgeEvidence = {
    reviewedBy: evidence.reviewedBy,
    method: evidence.method,
    reference: evidence.reference ?? null,
    grantedByStaffId: actor.id,
    grantedAt: new Date().toISOString(),
  }

  await client.userBadge.upsert({
    where: { userId_kind: { userId, kind: 'VERIFIED' } },
    create: { userId, kind: 'VERIFIED', evidence: snapshot },
    update: { evidence: snapshot },
  })
}

export async function revokeVerifiedBadge(
  actor: SessionUser,
  userId: string,
  client: DbClient = db,
): Promise<void> {
  if (actor.staffRole === null) throw forbidden('Only Roro staff can revoke the verified badge.')
  await client.userBadge.deleteMany({ where: { userId, kind: 'VERIFIED' } })
}

/** The badges to render on a profile, newest first, with their descriptions. */
export async function listBadges(
  userId: string,
  client: DbClient = db,
): Promise<Array<{ kind: BadgeKind; grantedAt: Date; criterion: BadgeCriterion }>> {
  const rows = await client.userBadge.findMany({
    where: { userId, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
    select: { kind: true, grantedAt: true },
    orderBy: { grantedAt: 'desc' },
  })
  return rows.map((row) => ({ ...row, criterion: BADGE_CRITERIA[row.kind] }))
}
