import type { Payment, PaymentPurpose, PaymentStatus, PrismaClient } from '@/generated/prisma'
import type { SessionUser } from '@/lib/auth'
import { hasStaffRole } from '@/lib/auth'
import { sha256Hex } from '@/lib/crypto'
import { db, type DbClient, type Tx } from '@/lib/db'
import { getEnv } from '@/lib/env'
import {
  AppError,
  badRequest,
  conflict,
  forbidden,
  internal,
  notFound,
  preconditionFailed,
} from '@/lib/errors'
import { computeOrderTotals, isCurrency, type Currency } from '@/lib/money'
import { currentProviderName, getPaymentProvider, type PaymentIntentResult } from '@/lib/payments'

/**
 * Payments.
 *
 * Rules that hold everywhere in this file:
 *
 *   * `PaymentStatus` is never taken from a caller. There is no input shape in
 *     this module that carries a status; every transition is decided here from
 *     a provider event or an explicit refund, and every write is guarded by the
 *     status it expects to find, so a duplicate or out-of-order delivery cannot
 *     move a payment backwards.
 *   * Money changes hands inside one `db.$transaction` together with the Order
 *     or Milestone status it implies, so a paid order can never exist without a
 *     succeeded payment, or the reverse.
 *   * Amounts are recomputed with `@/lib/money`, never read from the client and
 *     never trusted from the provider: a provider event that disagrees with our
 *     stored amount is an incident, not an update.
 */

// ---------------------------------------------------------------------------
// Pure helpers (unit-tested without a database)
// ---------------------------------------------------------------------------

export interface IdempotencyKeyInput {
  purpose: PaymentPurpose
  /** Order id or milestone id — the thing being paid for. */
  subjectId: string
  amountMinor: number
  currency: string
  /**
   * Retry counter. A failed attempt must be retryable, but two concurrent
   * submissions of the *same* attempt must collide on the unique index rather
   * than create two charges.
   */
  attempt?: number
}

/**
 * Deterministic key for a logical charge. Derived only from the thing being
 * paid for, so a double-submitted checkout produces the same key twice and the
 * `Payment.idempotencyKey` unique index rejects the second row.
 */
export function deriveIdempotencyKey(input: IdempotencyKeyInput): string {
  const prefix = input.purpose === 'ORDER' ? 'ord' : 'mst'
  const digest = sha256Hex(
    [
      'roro-payment:v1',
      input.purpose,
      input.subjectId,
      String(input.amountMinor),
      input.currency,
      String(input.attempt ?? 1),
    ].join(':'),
  )
  return `${prefix}_${digest.slice(0, 40)}`
}

export interface RefundableSnapshot {
  status: PaymentStatus
  amountMinor: number
  refundedMinor: number
}

/**
 * Validate a refund against what was actually captured and already returned.
 * Returns the resulting cumulative refunded total.
 */
export function assertRefundable(payment: RefundableSnapshot, amountMinor: number): number {
  if (!Number.isInteger(amountMinor) || amountMinor <= 0) {
    throw badRequest('A refund must be a positive whole number of minor units.')
  }
  if (payment.status !== 'SUCCEEDED' && payment.status !== 'PARTIALLY_REFUNDED') {
    throw preconditionFailed('Only a captured payment can be refunded.')
  }
  const remaining = payment.amountMinor - payment.refundedMinor
  if (remaining <= 0) {
    throw conflict('This payment has already been fully refunded.')
  }
  if (amountMinor > remaining) {
    throw conflict('A refund cannot exceed the amount still held for this payment.', {
      requested: amountMinor,
      remaining,
    })
  }
  return payment.refundedMinor + amountMinor
}

/** Cumulative refunded totals only ever move forward, and never past the capture. */
export function clampRefundedTotal(
  payment: { amountMinor: number; refundedMinor: number },
  reportedTotalMinor: number,
): number {
  if (!Number.isInteger(reportedTotalMinor)) return payment.refundedMinor
  return Math.min(Math.max(reportedTotalMinor, payment.refundedMinor), payment.amountMinor)
}

export function statusForRefundedTotal(
  amountMinor: number,
  refundedMinor: number,
): PaymentStatus {
  if (refundedMinor <= 0) return 'SUCCEEDED'
  return refundedMinor >= amountMinor ? 'REFUNDED' : 'PARTIALLY_REFUNDED'
}

// ---------------------------------------------------------------------------
// Infrastructure helpers
// ---------------------------------------------------------------------------

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'P2002'
  )
}

function hasTransaction(client: DbClient): client is PrismaClient {
  return typeof (client as PrismaClient).$transaction === 'function'
}

/**
 * Run `fn` in a transaction, or join the caller's if one is already open —
 * Postgres has no nested transactions, so re-opening one would silently commit
 * the inner work independently.
 */
async function inTransaction<T>(client: DbClient, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (hasTransaction(client)) return client.$transaction(fn)
  return fn(client as Tx)
}

function currencyOf(value: string, context: string): Currency {
  if (!isCurrency(value)) {
    throw internal(`Unsupported currency stored on ${context}.`)
  }
  return value
}

// ---------------------------------------------------------------------------
// Creating payments
// ---------------------------------------------------------------------------

export interface OrderPaymentResult {
  payment: Payment
  intent: PaymentIntentResult
  /** True when an in-flight attempt was returned instead of a new charge. */
  reused: boolean
}

/**
 * Start payment for an order.
 *
 * The order's totals are recomputed from its items before anything is charged,
 * so a row whose stored total has drifted from its lines (a stale cart, a
 * partially applied edit, a tampered write) is refused rather than billed.
 */
export async function createOrderPayment(
  actor: SessionUser,
  input: { orderId: string },
  client: DbClient = db,
): Promise<OrderPaymentResult> {
  // The predicate does the authorization: this query cannot return an order
  // belonging to somebody else.
  const order = await client.order.findFirst({
    where: { id: input.orderId, buyerId: actor.id },
    include: { items: true, payments: true },
  })
  if (!order) throw notFound('Order not found.')

  if (order.status !== 'NEW' && order.status !== 'AWAITING_PAYMENT') {
    throw conflict('This order can no longer be paid.', { status: order.status })
  }

  const currency = currencyOf(order.currency, 'an order')
  const totals = computeOrderTotals({
    lineTotalsMinor: order.items.map((item) => item.totalMinor),
    discountMinor: order.discountMinor,
    taxRateBps: order.taxRateBps,
    platformFeeBps: getEnv().payments.platformFeeBps,
    currency,
  })

  if (
    totals.subtotalMinor !== order.subtotalMinor ||
    totals.taxMinor !== order.taxMinor ||
    totals.totalMinor !== order.totalMinor
  ) {
    throw conflict('This order needs to be refreshed before it can be paid.', {
      stored: {
        subtotalMinor: order.subtotalMinor,
        taxMinor: order.taxMinor,
        totalMinor: order.totalMinor,
      },
      computed: totals,
    })
  }
  if (totals.totalMinor <= 0) {
    throw preconditionFailed('This order has nothing to pay.')
  }

  const settled = order.payments.find(
    (payment) =>
      payment.status === 'SUCCEEDED' ||
      payment.status === 'PARTIALLY_REFUNDED' ||
      payment.status === 'REFUNDED',
  )
  if (settled) throw conflict('This order has already been paid.')

  const inFlight = order.payments.find(
    (payment) =>
      (payment.status === 'REQUIRES_PAYMENT' || payment.status === 'PROCESSING') &&
      payment.amountMinor === totals.totalMinor,
  )
  if (inFlight?.providerRef) {
    const provider = getPaymentProvider()
    return { payment: inFlight, intent: await provider.retrieve(inFlight.providerRef), reused: true }
  }

  if (inFlight) {
    // An in-flight row with no providerRef: `createOrderFromCart` always writes
    // one so an order can never exist without a Payment, but it deliberately
    // does not call the provider, so that row has never been given a reference.
    //
    // It has to be *adopted* rather than ignored. Falling through to
    // startPayment left the original stranded at REQUIRES_PAYMENT forever and
    // created a second row beside it — two payments for one order, only one of
    // which any settlement could ever match.
    const provider = getPaymentProvider()
    const intent = await provider.createPaymentIntent({
      purpose: 'ORDER',
      paymentId: inFlight.id,
      amountMinor: totals.totalMinor,
      currency,
      description: `Roro order ${order.number}`,
      idempotencyKey: inFlight.idempotencyKey,
    })
    const payment = await client.payment.update({
      where: { id: inFlight.id },
      data: { providerRef: intent.providerRef, provider: provider.name },
    })
    await client.order.updateMany({
      where: { id: order.id, status: { in: ['NEW', 'AWAITING_PAYMENT'] } },
      data: { status: 'AWAITING_PAYMENT', placedAt: order.placedAt ?? new Date() },
    })
    return { payment, intent, reused: true }
  }

  return startPayment({
    client,
    purpose: 'ORDER',
    subjectId: order.id,
    attempt: order.payments.length + 1,
    amountMinor: totals.totalMinor,
    currency,
    description: `Roro order ${order.number}`,
    link: { orderId: order.id },
    onCreated: async (tx) => {
      // The order is only marked as awaiting payment once the Payment row
      // exists, in the same transaction — the two can never disagree.
      await tx.order.updateMany({
        where: { id: order.id, status: { in: ['NEW', 'AWAITING_PAYMENT'] } },
        data: { status: 'AWAITING_PAYMENT', placedAt: order.placedAt ?? new Date() },
      })
    },
  })
}

/**
 * Fund a milestone (escrow).
 *
 * The money is held, not paid out: the milestone becomes `FUNDED` only when the
 * provider confirms the charge by webhook, and it is released to the provider's
 * balance separately when the client approves the work. Payout aggregation only
 * ever counts `RELEASED` milestones.
 */
export async function fundMilestone(
  actor: SessionUser,
  input: { milestoneId: string },
  client: DbClient = db,
): Promise<OrderPaymentResult> {
  // Only the paying client of the project may fund it, enforced by predicate.
  const milestone = await client.milestone.findFirst({
    where: { id: input.milestoneId, project: { clientId: actor.id } },
    include: { payments: true, project: { select: { number: true } } },
  })
  if (!milestone) throw notFound('Milestone not found.')

  if (milestone.status !== 'PLANNED') {
    throw conflict('This milestone is not awaiting funding.', { status: milestone.status })
  }
  if (milestone.amountMinor <= 0) {
    throw preconditionFailed('This milestone has no amount to fund.')
  }

  const currency = currencyOf(milestone.currency, 'a milestone')

  const settled = milestone.payments.find(
    (payment) =>
      payment.status === 'SUCCEEDED' ||
      payment.status === 'PARTIALLY_REFUNDED' ||
      payment.status === 'REFUNDED',
  )
  if (settled) throw conflict('This milestone has already been funded.')

  const inFlight = milestone.payments.find(
    (payment) =>
      (payment.status === 'REQUIRES_PAYMENT' || payment.status === 'PROCESSING') &&
      payment.amountMinor === milestone.amountMinor,
  )
  if (inFlight?.providerRef) {
    const provider = getPaymentProvider()
    return { payment: inFlight, intent: await provider.retrieve(inFlight.providerRef), reused: true }
  }

  return startPayment({
    client,
    purpose: 'MILESTONE_FUNDING',
    subjectId: milestone.id,
    attempt: milestone.payments.length + 1,
    amountMinor: milestone.amountMinor,
    currency,
    description: `Milestone "${milestone.title}" on project ${milestone.project.number}`,
    link: { milestoneId: milestone.id },
  })
}

interface StartPaymentInput {
  client: DbClient
  purpose: PaymentPurpose
  subjectId: string
  attempt: number
  amountMinor: number
  currency: Currency
  description: string
  link: { orderId?: string; milestoneId?: string }
  onCreated?: (tx: Tx) => Promise<void>
}

async function startPayment(input: StartPaymentInput): Promise<OrderPaymentResult> {
  const { client, purpose, subjectId, amountMinor, currency } = input
  const idempotencyKey = deriveIdempotencyKey({
    purpose,
    subjectId,
    amountMinor,
    currency,
    attempt: input.attempt,
  })

  let payment: Payment
  let reused = false
  try {
    payment = await inTransaction(client, async (tx) => {
      const created = await tx.payment.create({
        data: {
          purpose,
          // Status is set here, from a literal. There is deliberately no path
          // by which a caller can supply it.
          status: 'REQUIRES_PAYMENT',
          provider: currentProviderName(),
          amountMinor,
          currency,
          idempotencyKey,
          metadata: { attempt: input.attempt },
          ...input.link,
        },
      })
      await input.onCreated?.(tx)
      return created
    })
  } catch (error) {
    if (!isUniqueViolation(error)) throw error
    // A concurrent submit won the race. Its row is the one charge that exists.
    const existing = await client.payment.findUnique({ where: { idempotencyKey } })
    if (!existing) throw error
    payment = existing
    reused = true
  }

  if (reused && payment.providerRef) {
    const provider = getPaymentProvider()
    return { payment, intent: await provider.retrieve(payment.providerRef), reused: true }
  }

  // The provider call is deliberately outside the transaction: holding a
  // database transaction open across a network round trip to the PSP would keep
  // row locks for the duration of somebody else's outage.
  let intent: PaymentIntentResult
  try {
    intent = await getPaymentProvider().createPaymentIntent({
      paymentId: payment.id,
      idempotencyKey,
      amountMinor,
      currency,
      purpose,
      description: input.description,
      metadata: { paymentId: payment.id, purpose, subjectId },
    })
  } catch (error) {
    await client.payment
      .updateMany({
        where: { id: payment.id, status: 'REQUIRES_PAYMENT' },
        data: { status: 'FAILED', failureReason: 'provider_unavailable' },
      })
      .catch(() => undefined)
    throw error instanceof AppError
      ? error
      : new AppError('PAYMENT_FAILED', 'The payment could not be started. Please try again.', {
          cause: error,
        })
  }

  const updated = await client.payment.update({
    where: { id: payment.id },
    data: { providerRef: intent.providerRef },
  })

  return { payment: updated, intent, reused }
}

// ---------------------------------------------------------------------------
// Settlement — driven by webhooks only
// ---------------------------------------------------------------------------

/**
 * A settlement fact reported by the provider.
 *
 * IMPORTANT: the functions below are called from the verified webhook receiver
 * and from nowhere else. A browser returning to a success URL proves nothing —
 * the redirect is attacker-controlled, it can be replayed, and it never arrives
 * at all if the customer closes the tab. Payment state changes when the
 * provider says so over a signed channel.
 */
export interface ProviderSettlement {
  providerRef: string
  amountMinor: number
  currency: string
  occurredAt?: Date
  failureReason?: string | null
  /** Cumulative refunded total as the provider reports it. */
  refundedMinor?: number
}

export interface SettlementResult {
  payment: Payment
  /** False when the event was a duplicate or arrived out of order. */
  changed: boolean
}

async function loadForSettlement(tx: Tx, providerRef: string): Promise<Payment> {
  const payment = await tx.payment.findUnique({ where: { providerRef } })
  if (!payment) {
    throw notFound('No payment matches this provider reference.', { providerRef })
  }
  return payment
}

function assertAmountMatches(payment: Payment, settlement: ProviderSettlement): void {
  if (payment.amountMinor !== settlement.amountMinor || payment.currency !== settlement.currency) {
    // Never adjust our amount to match the provider's: a mismatch means the
    // event does not describe this charge, and quietly accepting it would let a
    // forged-but-valid event change what was charged.
    throw conflict('The provider event does not match the recorded payment amount.', {
      paymentId: payment.id,
      expected: { amountMinor: payment.amountMinor, currency: payment.currency },
      received: { amountMinor: settlement.amountMinor, currency: settlement.currency },
    })
  }
}

export async function markPaymentSucceeded(
  settlement: ProviderSettlement,
  client: DbClient = db,
): Promise<SettlementResult> {
  return inTransaction(client, async (tx) => {
    const payment = await loadForSettlement(tx, settlement.providerRef)

    // A success arriving after a refund, or a second copy of the same event,
    // must not resurrect or re-apply anything.
    if (payment.status !== 'REQUIRES_PAYMENT' && payment.status !== 'PROCESSING') {
      return { payment, changed: false }
    }
    assertAmountMatches(payment, settlement)

    const succeededAt = settlement.occurredAt ?? new Date()
    const claimed = await tx.payment.updateMany({
      where: { id: payment.id, status: { in: ['REQUIRES_PAYMENT', 'PROCESSING'] } },
      data: { status: 'SUCCEEDED', succeededAt, failureReason: null },
    })
    if (claimed.count === 0) {
      // Another delivery of the same event committed first.
      return { payment: await loadForSettlement(tx, settlement.providerRef), changed: false }
    }

    if (payment.orderId) {
      // Guarded so a redelivery cannot drag a DELIVERED order back to PAID.
      await tx.order.updateMany({
        where: { id: payment.orderId, status: { in: ['NEW', 'AWAITING_PAYMENT'] } },
        data: { status: 'PAID', paidAt: succeededAt },
      })
    }
    if (payment.milestoneId) {
      await tx.milestone.updateMany({
        where: { id: payment.milestoneId, status: 'PLANNED' },
        data: { status: 'FUNDED', fundedAt: succeededAt },
      })
    }

    return { payment: await loadForSettlement(tx, settlement.providerRef), changed: true }
  })
}

export async function markPaymentProcessing(
  settlement: ProviderSettlement,
  client: DbClient = db,
): Promise<SettlementResult> {
  return inTransaction(client, async (tx) => {
    const payment = await loadForSettlement(tx, settlement.providerRef)
    if (payment.status !== 'REQUIRES_PAYMENT') return { payment, changed: false }

    const claimed = await tx.payment.updateMany({
      where: { id: payment.id, status: 'REQUIRES_PAYMENT' },
      data: { status: 'PROCESSING' },
    })
    return {
      payment: await loadForSettlement(tx, settlement.providerRef),
      changed: claimed.count > 0,
    }
  })
}

export async function markPaymentFailed(
  settlement: ProviderSettlement,
  client: DbClient = db,
): Promise<SettlementResult> {
  return inTransaction(client, async (tx) => {
    const payment = await loadForSettlement(tx, settlement.providerRef)
    if (payment.status !== 'REQUIRES_PAYMENT' && payment.status !== 'PROCESSING') {
      return { payment, changed: false }
    }

    const claimed = await tx.payment.updateMany({
      where: { id: payment.id, status: { in: ['REQUIRES_PAYMENT', 'PROCESSING'] } },
      data: { status: 'FAILED', failureReason: settlement.failureReason ?? 'payment_failed' },
    })
    if (claimed.count === 0) {
      return { payment: await loadForSettlement(tx, settlement.providerRef), changed: false }
    }

    if (payment.orderId) {
      await tx.order.updateMany({
        where: { id: payment.orderId, status: 'AWAITING_PAYMENT' },
        data: { status: 'FAILED' },
      })
    }
    // A milestone stays PLANNED: the client can simply try funding it again.

    return { payment: await loadForSettlement(tx, settlement.providerRef), changed: true }
  })
}

export async function markPaymentCancelled(
  settlement: ProviderSettlement,
  client: DbClient = db,
): Promise<SettlementResult> {
  return inTransaction(client, async (tx) => {
    const payment = await loadForSettlement(tx, settlement.providerRef)
    if (payment.status !== 'REQUIRES_PAYMENT' && payment.status !== 'PROCESSING') {
      return { payment, changed: false }
    }

    const claimed = await tx.payment.updateMany({
      where: { id: payment.id, status: { in: ['REQUIRES_PAYMENT', 'PROCESSING'] } },
      data: { status: 'CANCELLED', failureReason: settlement.failureReason ?? 'cancelled' },
    })
    if (claimed.count === 0) {
      return { payment: await loadForSettlement(tx, settlement.providerRef), changed: false }
    }

    if (payment.orderId) {
      await tx.order.updateMany({
        where: { id: payment.orderId, status: 'AWAITING_PAYMENT' },
        data: { status: 'CANCELLED' },
      })
    }

    return { payment: await loadForSettlement(tx, settlement.providerRef), changed: true }
  })
}

/**
 * Reconcile a refund the provider reports (a chargeback, or a refund issued
 * from the provider's own dashboard). The event carries a cumulative total, so
 * applying it twice is a no-op.
 */
export async function applyProviderRefund(
  settlement: ProviderSettlement,
  client: DbClient = db,
): Promise<SettlementResult> {
  return inTransaction(client, async (tx) => {
    const payment = await loadForSettlement(tx, settlement.providerRef)
    if (
      payment.status !== 'SUCCEEDED' &&
      payment.status !== 'PARTIALLY_REFUNDED' &&
      payment.status !== 'REFUNDED'
    ) {
      throw conflict('A refund was reported for a payment that was never captured.', {
        paymentId: payment.id,
        status: payment.status,
      })
    }

    const refundedMinor = clampRefundedTotal(payment, settlement.refundedMinor ?? 0)
    if (refundedMinor === payment.refundedMinor) return { payment, changed: false }

    const status = statusForRefundedTotal(payment.amountMinor, refundedMinor)
    const claimed = await tx.payment.updateMany({
      // Optimistic guard on the value we based the decision on.
      where: { id: payment.id, refundedMinor: payment.refundedMinor },
      data: { refundedMinor, status },
    })
    if (claimed.count === 0) {
      return { payment: await loadForSettlement(tx, settlement.providerRef), changed: false }
    }

    await applyRefundSideEffects(tx, payment.orderId, status)

    return { payment: await loadForSettlement(tx, settlement.providerRef), changed: true }
  })
}

async function applyRefundSideEffects(
  tx: Tx,
  orderId: string | null,
  status: PaymentStatus,
): Promise<void> {
  if (!orderId || status !== 'REFUNDED') return
  await tx.order.updateMany({
    where: { id: orderId, status: { notIn: ['REFUNDED', 'CANCELLED'] } },
    data: { status: 'REFUNDED', refundedAt: new Date() },
  })
}

// ---------------------------------------------------------------------------
// Refunds we initiate
// ---------------------------------------------------------------------------

export interface RefundPaymentInput {
  paymentId: string
  /** Partial refunds are the normal case; pass the full remainder for a full one. */
  amountMinor: number
  reason?: string
}

/**
 * Issue a refund. Staff-only: refunds move money out of the platform, so they
 * are a support action taken against a decided dispute, never something a party
 * to the transaction can trigger for themselves.
 */
export async function refundPayment(
  actor: SessionUser,
  input: RefundPaymentInput,
  client: DbClient = db,
): Promise<Payment> {
  if (!hasStaffRole(actor, 'SUPPORT')) {
    throw forbidden('Refunds are issued by Roro support.')
  }

  const payment = await client.payment.findUnique({ where: { id: input.paymentId } })
  if (!payment) throw notFound('Payment not found.')
  if (!payment.providerRef) {
    throw preconditionFailed('This payment was never sent to the payment provider.')
  }

  const refundedAfter = assertRefundable(payment, input.amountMinor)
  const status = statusForRefundedTotal(payment.amountMinor, refundedAfter)

  // Reserve first, call the provider second. A crash between the two leaves the
  // refund recorded but unsent, which support can retry; the reverse ordering
  // would allow two concurrent requests to both pass the cap check and send two
  // refunds for the same money.
  const reserved = await inTransaction(client, async (tx) => {
    const claimed = await tx.payment.updateMany({
      where: { id: payment.id, refundedMinor: payment.refundedMinor, status: payment.status },
      data: { refundedMinor: refundedAfter, status },
    })
    if (claimed.count === 0) {
      throw conflict('This payment changed while the refund was being prepared. Try again.')
    }
    await applyRefundSideEffects(tx, payment.orderId, status)
    return true
  })
  if (!reserved) throw internal('Refund could not be reserved.')

  try {
    await getPaymentProvider().refund({
      providerRef: payment.providerRef,
      amountMinor: input.amountMinor,
      reason: input.reason,
      // Same refund, same key: a retry after a timeout cannot double-refund at
      // the provider either.
      idempotencyKey: `rfnd_${sha256Hex(`${payment.id}:${refundedAfter}`).slice(0, 40)}`,
    })
  } catch (error) {
    // Release the reservation so support can retry once the provider recovers.
    await client.payment
      .updateMany({
        where: { id: payment.id, refundedMinor: refundedAfter },
        data: { refundedMinor: payment.refundedMinor, status: payment.status },
      })
      .catch(() => undefined)
    throw error instanceof AppError
      ? error
      : new AppError('PAYMENT_FAILED', 'The refund could not be sent to the payment provider.', {
          cause: error,
        })
  }

  const updated = await client.payment.findUnique({ where: { id: payment.id } })
  if (!updated) throw internal('Payment disappeared while refunding.')
  return updated
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/** A buyer may read their own payments; staff may read any. */
export async function getPayment(
  actor: SessionUser,
  paymentId: string,
  client: DbClient = db,
): Promise<Payment> {
  const payment = await client.payment.findFirst({
    where: hasStaffRole(actor, 'SUPPORT')
      ? { id: paymentId }
      : {
          id: paymentId,
          OR: [
            { order: { buyerId: actor.id } },
            { milestone: { project: { clientId: actor.id } } },
          ],
        },
  })
  if (!payment) throw notFound('Payment not found.')
  return payment
}
