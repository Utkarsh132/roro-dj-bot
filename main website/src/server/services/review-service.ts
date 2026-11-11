import 'server-only'
import type { Prisma, PrismaClient, Review } from '@/generated/prisma'
import { hasStaffRole, isStaff, type SessionUser } from '@/lib/auth'
import { db, type DbClient, type Tx } from '@/lib/db'
import { badRequest, conflict, forbidden, notFound, validationFailed } from '@/lib/errors'
import { recordAudit } from './audit-service'
import { notify } from './notification-service'
import { notificationLink } from '@/lib/notification-links'

/**
 * Reviews.
 *
 * The only claim on this platform that is worth anything is "this person paid
 * for work and this is what they thought of it". That claim is protected in two
 * ways here:
 *
 *   * A review can only be written by the client of a project that reached
 *     `COMPLETED`, proven by the query predicate rather than by anything the
 *     caller sends.
 *   * `isVerifiedPurchase` is derived from that same predicate and is not part
 *     of any input type in this file. There is deliberately no path by which a
 *     caller can set it — see `CreateReviewInput`.
 */

function hasTransaction(client: DbClient): client is PrismaClient {
  return typeof (client as PrismaClient).$transaction === 'function'
}

async function inTransaction<T>(client: DbClient, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (hasTransaction(client)) return client.$transaction(fn)
  return fn(client as Tx)
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: string }).code === 'P2002'
  )
}

// ---------------------------------------------------------------------------
// Creation
// ---------------------------------------------------------------------------

/**
 * Note what is absent: no `isVerifiedPurchase`, no `subjectId`, no `serviceId`.
 * All three are facts about the project, so they are read from the project row
 * inside the transaction. Adding any of them here would make the verified badge
 * a client-supplied string.
 */
export interface CreateReviewInput {
  projectId: string
  rating: number
  communication?: number | null
  quality?: number | null
  deadlines?: number | null
  body?: string | null
}

function assertScore(name: string, value: number | null | undefined, required: boolean): void {
  if (value === null || value === undefined) {
    if (required) throw validationFailed({ [name]: ['Give a score from 1 to 5.'] })
    return
  }
  if (!Number.isInteger(value) || value < 1 || value > 5) {
    throw validationFailed({ [name]: ['Scores run from 1 to 5.'] })
  }
}

export async function createReview(
  actor: SessionUser,
  input: CreateReviewInput,
  client: DbClient = db,
): Promise<Review> {
  assertScore('rating', input.rating, true)
  assertScore('communication', input.communication, false)
  assertScore('quality', input.quality, false)
  assertScore('deadlines', input.deadlines, false)

  const review = await inTransaction(client, async (tx) => {
    // The predicate is the authorization: only the client of a completed
    // project matches, so a non-party or an unfinished project simply has no row.
    const project = await tx.project.findFirst({
      where: { id: input.projectId, clientId: actor.id, status: 'COMPLETED' },
      select: { id: true, providerId: true, serviceId: true, title: true },
    })
    if (!project) {
      throw notFound('You can only review a project you commissioned and completed.')
    }

    try {
      return await tx.review.create({
        data: {
          authorId: actor.id,
          subjectId: project.providerId,
          projectId: project.id,
          serviceId: project.serviceId,
          rating: input.rating,
          communication: input.communication ?? null,
          quality: input.quality ?? null,
          deadlines: input.deadlines ?? null,
          body: input.body ?? null,
          // Server-derived, from the completed project we just matched. This is
          // the only assignment of this field anywhere in the service.
          isVerifiedPurchase: true,
        },
      })
    } catch (error) {
      // `Review.projectId` is unique — one review per engagement, enforced by
      // the database rather than by a read-then-write race.
      if (isUniqueViolation(error)) throw conflict('You have already reviewed this project.')
      throw error
    }
  })

  await notify(review.subjectId, {
    group: 'SOCIAL',
    type: 'review.received',
    title: `${actor.displayName} left you a ${review.rating}-star review`,
    body: review.body ?? undefined,
    // Reviews have no page of their own — the project the review is about is
    // the closest real destination, and it is the context the reader wants.
    // projectId is nullable, and a link built from null would read /projects/null.
    linkUrl: review.projectId ? notificationLink.project(review.projectId) : undefined,
    actorId: actor.id,
  })

  return review
}

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

/**
 * The reviewed party gets one reply, and only one: a thread would turn a review
 * page into an argument, and an editable reply would let a seller rewrite the
 * record after the fact.
 */
export async function respondToReview(
  actor: SessionUser,
  input: { reviewId: string; response: string },
  client: DbClient = db,
): Promise<Review> {
  const response = input.response.trim()
  if (response === '') throw badRequest('Write a response first.')

  const claimed = await client.review.updateMany({
    where: { id: input.reviewId, subjectId: actor.id, response: null },
    data: { response, respondedAt: new Date() },
  })

  if (claimed.count === 0) {
    const exists = await client.review.findFirst({
      where: { id: input.reviewId, subjectId: actor.id },
      select: { id: true },
    })
    if (!exists) throw notFound('Review not found.')
    throw conflict('You have already responded to this review.')
  }

  const updated = await client.review.findUnique({ where: { id: input.reviewId } })
  if (!updated) throw notFound('Review not found.')
  return updated
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export interface RatingBreakdown {
  count: number
  verifiedCount: number
  /** Mean overall rating, or null when there is nothing to average. */
  average: number | null
  /** How many reviews gave each score, 1 through 5. */
  distribution: Record<1 | 2 | 3 | 4 | 5, number>
  communication: number | null
  quality: number | null
  deadlines: number | null
}

export interface ReviewPage {
  items: Review[]
  nextCursor: string | null
  breakdown: RatingBreakdown
}

const MAX_PAGE = 50

/** Hidden reviews stay visible to staff so a moderation decision can be reviewed. */
function visibilityWhere(viewer: SessionUser | null): Prisma.ReviewWhereInput {
  return viewer && isStaff(viewer) ? {} : { isHidden: false }
}

async function buildBreakdown(
  client: DbClient,
  where: Prisma.ReviewWhereInput,
): Promise<RatingBreakdown> {
  const [aggregate, verifiedCount, grouped] = await Promise.all([
    client.review.aggregate({
      where,
      _count: { _all: true },
      _avg: { rating: true, communication: true, quality: true, deadlines: true },
    }),
    client.review.count({ where: { ...where, isVerifiedPurchase: true } }),
    client.review.groupBy({ by: ['rating'], where, _count: { _all: true } }),
  ])

  const distribution: Record<1 | 2 | 3 | 4 | 5, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 }
  for (const row of grouped) {
    const score = row.rating as 1 | 2 | 3 | 4 | 5
    if (score >= 1 && score <= 5) distribution[score] = row._count._all
  }

  return {
    count: aggregate._count._all,
    verifiedCount,
    average: aggregate._avg.rating ?? null,
    distribution,
    communication: aggregate._avg.communication ?? null,
    quality: aggregate._avg.quality ?? null,
    deadlines: aggregate._avg.deadlines ?? null,
  }
}

async function listReviews(
  viewer: SessionUser | null,
  where: Prisma.ReviewWhereInput,
  options: { limit?: number; cursor?: string },
  client: DbClient,
): Promise<ReviewPage> {
  const limit = Math.min(Math.max(options.limit ?? 20, 1), MAX_PAGE)
  const scoped: Prisma.ReviewWhereInput = { ...where, ...visibilityWhere(viewer) }

  const items = await client.review.findMany({
    where: scoped,
    orderBy: { createdAt: 'desc' },
    take: limit + 1,
    ...(options.cursor ? { cursor: { id: options.cursor }, skip: 1 } : {}),
  })

  const nextCursor = items.length > limit ? (items[limit - 1]?.id ?? null) : null
  return {
    items: items.slice(0, limit),
    nextCursor,
    breakdown: await buildBreakdown(client, scoped),
  }
}

export async function listReviewsForUser(
  viewer: SessionUser | null,
  input: { subjectId: string; limit?: number; cursor?: string },
  client: DbClient = db,
): Promise<ReviewPage> {
  return listReviews(viewer, { subjectId: input.subjectId }, input, client)
}

export async function listReviewsForService(
  viewer: SessionUser | null,
  input: { serviceId: string; limit?: number; cursor?: string },
  client: DbClient = db,
): Promise<ReviewPage> {
  return listReviews(viewer, { serviceId: input.serviceId }, input, client)
}

// ---------------------------------------------------------------------------
// Moderation
// ---------------------------------------------------------------------------

/**
 * Hiding a review removes public evidence about a seller, so the reason is
 * mandatory and the action is audited. The row is never deleted: a hidden
 * review still counts as the one review that engagement is allowed.
 */
export async function hideReview(
  actor: SessionUser,
  input: { reviewId: string; reason: string; hidden?: boolean },
  client: DbClient = db,
): Promise<Review> {
  if (!hasStaffRole(actor, 'MODERATOR', 'SUPPORT')) {
    throw forbidden('Reviews are moderated by Roro staff.')
  }
  const reason = input.reason.trim()
  if (reason.length < 3) {
    throw validationFailed({ reason: ['Record why this review was hidden.'] })
  }

  const isHidden = input.hidden ?? true

  return inTransaction(client, async (tx) => {
    const before = await tx.review.findUnique({ where: { id: input.reviewId } })
    if (!before) throw notFound('Review not found.')

    const after = await tx.review.update({
      where: { id: before.id },
      data: { isHidden },
    })

    await recordAudit(
      {
        actor,
        action: isHidden ? 'review.hidden' : 'review.restored',
        subjectType: 'Review',
        subjectId: before.id,
        reason,
        before: { isHidden: before.isHidden },
        after: { isHidden: after.isHidden },
      },
      tx,
    )

    return after
  })
}
