import type { Payout, PayoutKind, PayoutStatus } from '@/generated/prisma'
import { hasStaffRole, type SessionUser } from '@/lib/auth'
import { db, type DbClient } from '@/lib/db'
import { badRequest, conflict, forbidden, internal, notFound } from '@/lib/errors'
import { getEnv } from '@/lib/env'
import { isCurrency, splitPlatformFee, type Currency } from '@/lib/money'
import { inPayoutTransaction, lockPayoutPayees } from './payout-lock'

/**
 * Seller payouts.
 *
 * A payout is an aggregation, never an independent number: it is the sum of the
 * seller's earnings that have actually been released and not refunded, split so
 * that `platformFee + sellerNet === gross` on every single line and therefore
 * on the total. If that identity ever failed, the platform would be paying out
 * money it did not take, so it is asserted rather than assumed.
 *
 * What counts as released:
 *   * an `OrderItem` on an order that is paid and past the point of delivery,
 *     with no refund recorded against any of its payments and no open dispute;
 *   * a `Milestone` that the client has approved and released, funded by a
 *     succeeded, unrefunded payment.
 *
 * Anything partially refunded is excluded in full rather than pro-rated: a
 * partial refund needs a human decision about who bears it, and paying out a
 * guess is worse than paying out late.
 */

const RELEASABLE_ORDER_STATUSES = ['PAID', 'PROCESSING', 'DELIVERED', 'COMPLETED'] as const
const BLOCKING_DISPUTE_STATUSES = ['OPEN', 'UNDER_REVIEW', 'AWAITING_RESPONSE'] as const

export type EarningsSource = 'ORDER_ITEM' | 'MILESTONE'

export interface EarningsLine {
  source: EarningsSource
  referenceId: string
  label: string
  occurredAt: Date
  grossMinor: number
  platformFeeMinor: number
  netMinor: number
  currency: Currency
  /**
   * `RECORDED` — the split agreed at sale time, stored on the order item.
   * `RECOMPUTED` — derived here with `splitPlatformFee` at the current rate,
   * because the line carried no usable split.
   */
  feeSource: 'RECORDED' | 'RECOMPUTED'
}

export interface EarningsTotals {
  currency: Currency
  lineCount: number
  grossMinor: number
  platformFeeMinor: number
  netMinor: number
}

export interface EarningsSummary {
  userId: string
  periodStart: Date
  periodEnd: Date
  lines: EarningsLine[]
  totals: EarningsTotals[]
}

export interface PeriodInput {
  userId: string
  periodStart: Date
  periodEnd: Date
}

function assertPeriod(periodStart: Date, periodEnd: Date): void {
  if (Number.isNaN(periodStart.getTime()) || Number.isNaN(periodEnd.getTime())) {
    throw badRequest('The payout period is not a valid date range.')
  }
  if (periodStart >= periodEnd) {
    throw badRequest('The payout period must start before it ends.')
  }
}

/** A user may only read their own earnings and payouts; staff may read any. */
function assertCanRead(actor: SessionUser, userId: string): void {
  if (actor.id === userId) return
  if (hasStaffRole(actor, 'SUPPORT')) return
  // 404 rather than 403 elsewhere would be right for a private resource, but
  // the user id is supplied by the caller here, so there is nothing to leak.
  throw forbidden('You can only view your own payouts.')
}

function assertPayoutOperator(actor: SessionUser): void {
  if (!hasStaffRole(actor, 'ADMIN')) {
    throw forbidden('Payouts are created by Roro finance staff.')
  }
}

function currencyOrThrow(value: string, context: string): Currency {
  if (!isCurrency(value)) throw internal(`Unsupported currency stored on ${context}.`)
  return value
}

/**
 * Use the split recorded at sale time when it reconciles; otherwise derive one.
 * Either way the returned fee and net add up to the gross exactly.
 */
function resolveSplit(
  grossMinor: number,
  recorded: { platformFeeMinor: number; sellerNetMinor: number } | null,
): { platformFeeMinor: number; netMinor: number; feeSource: 'RECORDED' | 'RECOMPUTED' } {
  if (
    recorded &&
    recorded.platformFeeMinor >= 0 &&
    recorded.sellerNetMinor > 0 &&
    recorded.platformFeeMinor + recorded.sellerNetMinor === grossMinor
  ) {
    return {
      platformFeeMinor: recorded.platformFeeMinor,
      netMinor: recorded.sellerNetMinor,
      feeSource: 'RECORDED',
    }
  }
  const split = splitPlatformFee(grossMinor, getEnv().payments.platformFeeBps)
  return { platformFeeMinor: split.platformFeeMinor, netMinor: split.netMinor, feeSource: 'RECOMPUTED' }
}

function totalsFrom(lines: EarningsLine[]): EarningsTotals[] {
  const byCurrency = new Map<Currency, EarningsTotals>()
  for (const line of lines) {
    const entry = byCurrency.get(line.currency) ?? {
      currency: line.currency,
      lineCount: 0,
      grossMinor: 0,
      platformFeeMinor: 0,
      netMinor: 0,
    }
    entry.lineCount += 1
    entry.grossMinor += line.grossMinor
    entry.platformFeeMinor += line.platformFeeMinor
    entry.netMinor += line.netMinor
    byCurrency.set(line.currency, entry)
  }

  for (const entry of byCurrency.values()) {
    if (entry.platformFeeMinor + entry.netMinor !== entry.grossMinor) {
      throw internal('Payout totals do not reconcile with the platform fee split.')
    }
  }
  return [...byCurrency.values()].sort((a, b) => a.currency.localeCompare(b.currency))
}

/** The released, unrefunded earnings for one seller in one period. */
export async function summariseSellerEarnings(
  actor: SessionUser,
  input: PeriodInput,
  client: DbClient = db,
): Promise<EarningsSummary> {
  assertCanRead(actor, input.userId)
  assertPeriod(input.periodStart, input.periodEnd)

  const window = { gte: input.periodStart, lt: input.periodEnd }

  const items = await client.orderItem.findMany({
    where: {
      sellerId: input.userId,
      order: {
        status: { in: [...RELEASABLE_ORDER_STATUSES] },
        paidAt: window,
        // Any refund at all takes the whole order out of this payout.
        payments: { none: { refundedMinor: { gt: 0 } } },
        disputes: { none: { status: { in: [...BLOCKING_DISPUTE_STATUSES] } } },
      },
    },
    include: { order: { select: { number: true, paidAt: true } } },
    orderBy: { id: 'asc' },
  })

  const milestones = await client.milestone.findMany({
    where: {
      status: 'RELEASED',
      releasedAt: window,
      project: { providerId: input.userId },
      payments: { some: { status: 'SUCCEEDED' }, none: { refundedMinor: { gt: 0 } } },
    },
    include: { project: { select: { number: true } } },
    orderBy: { id: 'asc' },
  })

  const lines: EarningsLine[] = []

  for (const item of items) {
    const currency = currencyOrThrow(item.currency, 'an order item')
    const split = resolveSplit(item.totalMinor, {
      platformFeeMinor: item.platformFeeMinor,
      sellerNetMinor: item.sellerNetMinor,
    })
    lines.push({
      source: 'ORDER_ITEM',
      referenceId: item.id,
      label: `${item.order.number} — ${item.titleSnapshot}`,
      occurredAt: item.order.paidAt ?? item.createdAt,
      grossMinor: item.totalMinor,
      platformFeeMinor: split.platformFeeMinor,
      netMinor: split.netMinor,
      currency,
      feeSource: split.feeSource,
    })
  }

  for (const milestone of milestones) {
    const currency = currencyOrThrow(milestone.currency, 'a milestone')
    const split = resolveSplit(milestone.amountMinor, null)
    lines.push({
      source: 'MILESTONE',
      referenceId: milestone.id,
      label: `${milestone.project.number} — ${milestone.title}`,
      occurredAt: milestone.releasedAt ?? milestone.updatedAt,
      grossMinor: milestone.amountMinor,
      platformFeeMinor: split.platformFeeMinor,
      netMinor: split.netMinor,
      currency,
      feeSource: split.feeSource,
    })
  }

  lines.sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime())

  return {
    userId: input.userId,
    periodStart: input.periodStart,
    periodEnd: input.periodEnd,
    lines,
    totals: totalsFrom(lines),
  }
}

export interface CreatePayoutInput extends PeriodInput {
  currency: Currency
  reference?: string
}

/**
 * Aggregate a period into a `Payout` row.
 *
 * The overlap check is what stops the same earnings being paid twice: the
 * schema has no unique constraint on (user, period), so this service refuses
 * any period that intersects an existing payout that has not failed.
 *
 * Scoped to `kind: SALES`. Publishing royalties for the same quarter are a
 * separate pipeline against a separate pot of money, and an unscoped check
 * would read a royalty payout for Q3 as proof that Q3 sales were already paid
 * — so a seller earning royalties would silently stop being paid for beats.
 */
export async function createPayoutForPeriod(
  actor: SessionUser,
  input: CreatePayoutInput,
  client: DbClient = db,
): Promise<Payout> {
  assertPayoutOperator(actor)
  assertPeriod(input.periodStart, input.periodEnd)

  return inPayoutTransaction(client, async tx => {
    await lockPayoutPayees(tx, [input.userId])
    const summary = await summariseSellerEarnings(
      actor,
      { userId: input.userId, periodStart: input.periodStart, periodEnd: input.periodEnd },
      tx,
    )
    const totals = summary.totals.find((entry) => entry.currency === input.currency)
    if (!totals || totals.netMinor <= 0) {
      throw conflict('There are no releasable earnings for this seller, period and currency.')
    }

    const overlapping = await tx.payout.findFirst({
      where: {
        userId: input.userId,
        kind: 'SALES',
        currency: input.currency,
        status: { not: 'FAILED' },
        periodStart: { lt: input.periodEnd },
        periodEnd: { gt: input.periodStart },
      },
    })
    if (overlapping) {
      throw conflict('A sales payout already covers part of this period.', {
        existingPayoutId: overlapping.id,
      })
    }

    return tx.payout.create({
      data: {
        userId: input.userId,
        kind: 'SALES',
        status: 'PENDING',
        amountMinor: totals.netMinor,
        currency: input.currency,
        periodStart: input.periodStart,
        periodEnd: input.periodEnd,
        reference: input.reference ?? null,
      },
    })
  })
}

/** Both kinds by default: a seller's payout history is one list to them. */
export async function listPayouts(
  actor: SessionUser,
  input: { userId: string; status?: PayoutStatus; kind?: PayoutKind },
  client: DbClient = db,
): Promise<Payout[]> {
  assertCanRead(actor, input.userId)
  return client.payout.findMany({
    where: {
      userId: input.userId,
      ...(input.status ? { status: input.status } : {}),
      ...(input.kind ? { kind: input.kind } : {}),
    },
    orderBy: { periodEnd: 'desc' },
  })
}

export async function getPayout(
  actor: SessionUser,
  payoutId: string,
  client: DbClient = db,
): Promise<Payout> {
  // The predicate carries the authorization, so a payout belonging to someone
  // else is indistinguishable from one that does not exist.
  const payout = await client.payout.findFirst({
    where: hasStaffRole(actor, 'SUPPORT') ? { id: payoutId } : { id: payoutId, userId: actor.id },
  })
  if (!payout) throw notFound('Payout not found.')
  return payout
}

/** Record that a pending payout was actually sent. Staff only. */
export async function markPayoutPaid(
  actor: SessionUser,
  input: { payoutId: string; reference?: string },
  client: DbClient = db,
): Promise<Payout> {
  assertPayoutOperator(actor)

  return inPayoutTransaction(client, async tx => {
    const current = await tx.payout.findUnique({ where: { id: input.payoutId }, select: { userId: true } })
    if (!current) throw notFound('Payout not found.')
    await lockPayoutPayees(tx, [current.userId])
    const updated = await tx.payout.updateMany({
      where: { id: input.payoutId, status: { in: ['PENDING', 'PROCESSING'] } },
      data: { status: 'PAID', paidAt: new Date(), ...(input.reference ? { reference: input.reference } : {}) },
    })
    if (updated.count === 0) {
      throw conflict('This payout is not awaiting payment.')
    }

    const payout = await tx.payout.findUnique({ where: { id: input.payoutId } })
    if (!payout) throw notFound('Payout not found.')
    return payout
  })
}
