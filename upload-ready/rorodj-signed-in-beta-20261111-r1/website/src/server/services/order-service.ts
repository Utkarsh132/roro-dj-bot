import 'server-only'
import type {
  Order,
  OrderItem,
  OrderStatus,
  Payment,
  Prisma,
  PrismaClient,
  Project,
} from '@/generated/prisma'
import { hasStaffRole, type SessionUser } from '@/lib/auth'
import { randomToken } from '@/lib/crypto'
import { db, type DbClient, type Tx } from '@/lib/db'
import { getEnv } from '@/lib/env'
import {
  badRequest,
  conflict,
  forbidden,
  internal,
  notFound,
  preconditionFailed,
} from '@/lib/errors'
import {
  allocateByBps,
  computeOrderTotals,
  isCurrency,
  splitPlatformFee,
  type Currency,
  type OrderTotals,
} from '@/lib/money'
import { currentProviderName } from '@/lib/payments'
import { DatabaseQueue } from '@/lib/queue/db-queue'
import { issueSystemDownloadGrant } from './asset-service'
import {
  cartItemInclude,
  evaluatePromo,
  liveStateFor,
  repriceLine,
  UNAVAILABLE_MESSAGES,
} from './cart-service'
import { issueLicence, revokeLicence } from './licence-service'
import { notify } from './notification-service'
import { deriveIdempotencyKey, refundPayment } from './payment-service'
import { generateRightsRecord } from './rights-service'
import { assessTax } from './tax-service'
import { notificationLink } from '@/lib/notification-links'

/**
 * Orders and checkout.
 *
 * The rules this file exists to enforce:
 *
 *   * **Nothing about money comes from the client.** Prices are read from the
 *     live tier inside the checkout transaction, totals come from
 *     `computeOrderTotals`, and the discount, tax and fee are recomputed there
 *     too. The request body carries a billing address and nothing else that
 *     costs money.
 *   * **Checkout is one transaction.** Re-validation, totals, order, items,
 *     cart clearing and the Payment row commit together or not at all, so there
 *     is no window in which an order exists with no payment or a cart has been
 *     emptied for an order that failed to write.
 *   * **Fulfilment is driven by the webhook.** `onPaymentSucceeded` is called
 *     from the verified provider webhook. A browser landing on a success URL
 *     proves nothing: it is attacker-controlled, replayable, and absent when
 *     the customer closes the tab.
 *   * **Splits reconcile exactly.** For every item,
 *     `platformFeeMinor + sellerNetMinor === totalMinor` after discount, and the
 *     order's platform fee is the sum of the items'. No cent is invented or
 *     lost by rounding.
 */

function hasTransaction(client: DbClient): client is PrismaClient {
  return typeof (client as PrismaClient).$transaction === 'function'
}

async function inTransaction<T>(client: DbClient, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (hasTransaction(client)) return client.$transaction(fn)
  return fn(client as Tx)
}

// ---------------------------------------------------------------------------
// Status machine (pure)
// ---------------------------------------------------------------------------

/**
 * Legal order transitions.
 *
 * `NEW → AWAITING_PAYMENT → PAID → PROCESSING → DELIVERED → COMPLETED` is the
 * happy path; `DISPUTED` and `REFUNDED` can interrupt it once money has moved.
 * Everything not listed is rejected, including every backwards move: an order
 * that has been delivered cannot become unpaid again.
 */
export const ORDER_TRANSITIONS: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = Object.freeze({
  NEW: ['AWAITING_PAYMENT', 'PAID', 'CANCELLED', 'FAILED'],
  AWAITING_PAYMENT: ['PAID', 'CANCELLED', 'FAILED'],
  PAID: ['PROCESSING', 'DELIVERED', 'DISPUTED', 'REFUNDED', 'CANCELLED'],
  PROCESSING: ['DELIVERED', 'DISPUTED', 'REFUNDED'],
  DELIVERED: ['COMPLETED', 'DISPUTED', 'REFUNDED'],
  COMPLETED: ['DISPUTED', 'REFUNDED'],
  DISPUTED: ['COMPLETED', 'REFUNDED', 'DELIVERED'],
  // Terminal. A buyer who wants the item again places a new order; a refunded
  // order is a closed financial record.
  REFUNDED: [],
  CANCELLED: [],
  FAILED: ['AWAITING_PAYMENT'],
})

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return ORDER_TRANSITIONS[from].includes(to)
}

export function assertTransition(from: OrderStatus, to: OrderStatus): void {
  if (from === to) return
  if (!canTransition(from, to)) {
    throw conflict(`An order cannot move from ${from} to ${to}.`, { from, to })
  }
}

// ---------------------------------------------------------------------------
// Line allocation (pure)
// ---------------------------------------------------------------------------

export interface OrderLineInput {
  sellerId: string
  lineTotalMinor: number
}

export interface AllocatedOrderLine extends OrderLineInput {
  /** This line's share of an order-level discount. */
  discountMinor: number
  /** What the buyer effectively paid for this line, before tax. */
  grossMinor: number
  platformFeeMinor: number
  sellerNetMinor: number
}

export interface AllocationResult {
  lines: AllocatedOrderLine[]
  /** Sum of the per-line fees — the authoritative platform fee for the order. */
  platformFeeMinor: number
  sellerNetMinor: number
  taxableMinor: number
}

/**
 * Spread an order-level discount across its lines and split each line into
 * platform fee and seller net.
 *
 * The discount is allocated with `allocateByBps` so the parts sum back to the
 * whole exactly; the fee is then taken per line, because it is per line that
 * money is owed to a seller. Summing rounded per-line fees is the only figure
 * that reconciles against what each seller is actually paid — a fee computed
 * once on the order total could differ by a cent and leave the payouts unable
 * to add up.
 */
export function allocateOrderLines(
  lines: OrderLineInput[],
  discountMinor: number,
  platformFeeBps: number,
): AllocationResult {
  const subtotalMinor = lines.reduce((total, line) => total + line.lineTotalMinor, 0)
  const clampedDiscount = Math.max(0, Math.min(discountMinor, subtotalMinor))
  const shares = allocateByBps(
    clampedDiscount,
    lines.map((line) => line.lineTotalMinor),
  )

  const allocated = lines.map<AllocatedOrderLine>((line, index) => {
    const lineDiscount = shares[index] ?? 0
    const grossMinor = line.lineTotalMinor - lineDiscount
    const split = splitPlatformFee(grossMinor, platformFeeBps)
    return {
      sellerId: line.sellerId,
      lineTotalMinor: line.lineTotalMinor,
      discountMinor: lineDiscount,
      grossMinor,
      platformFeeMinor: split.platformFeeMinor,
      sellerNetMinor: split.netMinor,
    }
  })

  const taxableMinor = allocated.reduce((total, line) => total + line.grossMinor, 0)
  const platformFeeMinor = allocated.reduce((total, line) => total + line.platformFeeMinor, 0)
  const sellerNetMinor = allocated.reduce((total, line) => total + line.sellerNetMinor, 0)

  // These are the invariants the whole file exists to keep. If one ever fails,
  // the safe outcome is a failed checkout, never a silently wrong split.
  if (taxableMinor !== subtotalMinor - clampedDiscount) {
    throw internal('Order line allocation did not reconcile against the subtotal.')
  }
  if (platformFeeMinor + sellerNetMinor !== taxableMinor) {
    throw internal('Platform fee and seller net did not reconcile against the gross.')
  }

  return { lines: allocated, platformFeeMinor, sellerNetMinor, taxableMinor }
}

// ---------------------------------------------------------------------------
// Order numbers
// ---------------------------------------------------------------------------

const NUMBER_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

export function generateOrderNumber(
  now: Date = new Date(),
  randomSource: (bytes: number) => string = randomToken,
): string {
  const raw = randomSource(24).replace(/[^a-zA-Z0-9]/g, '')
  const body = Array.from({ length: 8 }, (_, index) => {
    const code = raw.charCodeAt(index % raw.length) + index
    return NUMBER_ALPHABET[code % NUMBER_ALPHABET.length]
  }).join('')
  return `ROR-${now.getUTCFullYear()}-${body}`
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002'
}

// ---------------------------------------------------------------------------
// Checkout
// ---------------------------------------------------------------------------

export interface CreateOrderInput {
  billingName?: string | null
  /** ISO-3166 alpha-2, declared by the buyer. Drives the tax assessment. */
  billingCountry?: string | null
  vatId?: string | null
}

export interface CheckoutResult {
  order: Order
  items: OrderItem[]
  payment: Payment
  totals: OrderTotals
  /** Set when the tax treatment needs a human before the invoice is final. */
  taxRequiresManualReview: boolean
}

/**
 * Turn the buyer's cart into an order, in one transaction.
 *
 * Every price is re-read from the live tier here, even though the cart already
 * did it on the last render: the two reads are seconds apart and a producer can
 * change a price in between. The transaction is what makes the re-read binding.
 */
export async function createOrderFromCart(
  actor: SessionUser,
  input: CreateOrderInput = {},
  client: DbClient = db,
): Promise<CheckoutResult> {
  const platformFeeBps = getEnv().payments.platformFeeBps

  return inTransaction(client, async (tx) => {
    const cart = await tx.cart.findUnique({
      where: { userId: actor.id },
      include: { items: { include: cartItemInclude, orderBy: { createdAt: 'asc' } } },
    })
    if (!cart || cart.items.length === 0) {
      throw preconditionFailed('Your cart is empty.')
    }
    if (!isCurrency(cart.currency)) {
      throw badRequest('Your cart is in a currency that is not supported.')
    }
    const currency: Currency = cart.currency

    // --- re-validate every line against the live rows -----------------------
    interface PricedItem {
      item: (typeof cart.items)[number]
      sellerId: string
      unitPriceMinor: number
      lineTotalMinor: number
      title: string
    }
    const priced: PricedItem[] = []

    for (const item of cart.items) {
      const live = liveStateFor(item)
      const repricedLine = repriceLine(
        { priceMinor: item.priceMinor, currency: item.currency },
        live,
        { viewerId: actor.id, cartCurrency: cart.currency },
      )
      if (!repricedLine.isAvailable || !live) {
        throw conflict(
          repricedLine.unavailableReason
            ? UNAVAILABLE_MESSAGES[repricedLine.unavailableReason]
            : 'An item in your cart is no longer available.',
          { cartItemId: item.id, reason: repricedLine.unavailableReason },
        )
      }

      priced.push({
        item,
        sellerId: live.sellerId,
        unitPriceMinor: repricedLine.unitPriceMinor,
        lineTotalMinor: repricedLine.unitPriceMinor * item.quantity,
        title:
          item.kind === 'TRACK_LICENCE'
            ? `${item.track?.title ?? 'Track'} — ${item.option?.name ?? 'Licence'}`
            : `${item.servicePackage?.service.title ?? 'Service'} — ${item.servicePackage?.name ?? 'Package'}`,
      })
    }

    const subtotalMinor = priced.reduce((total, line) => total + line.lineTotalMinor, 0)
    if (subtotalMinor <= 0) throw preconditionFailed('There is nothing to pay for in this order.')

    // --- promo, re-evaluated live inside the transaction --------------------
    let discountMinor = 0
    let promoCode: string | null = null
    if (cart.promoCode) {
      const promo = await tx.promoCode.findUnique({ where: { code: cart.promoCode } })
      const evaluation = evaluatePromo(promo, subtotalMinor, currency)
      if (evaluation.isValid && promo) {
        // Claim the redemption under the same condition that validated it, so
        // the last available redemption cannot be used twice concurrently.
        const claimed = await tx.promoCode.updateMany({
          where: {
            code: promo.code,
            isActive: true,
            ...(promo.maxRedemptions !== null
              ? { redemptionCount: { lt: promo.maxRedemptions } }
              : {}),
          },
          data: { redemptionCount: { increment: 1 } },
        })
        if (claimed.count > 0) {
          discountMinor = evaluation.discountMinor
          promoCode = promo.code
        }
      }
    }

    // --- tax ----------------------------------------------------------------
    const assessment = await assessTax(
      {
        taxableMinor: subtotalMinor - discountMinor,
        countryCode: input.billingCountry ?? null,
        vatId: input.vatId ?? null,
      },
      tx,
    )

    const totals = computeOrderTotals({
      lineTotalsMinor: priced.map((line) => line.lineTotalMinor),
      discountMinor,
      taxRateBps: assessment.rateBps,
      platformFeeBps,
      currency,
    })

    const allocation = allocateOrderLines(
      priced.map((line) => ({ sellerId: line.sellerId, lineTotalMinor: line.lineTotalMinor })),
      discountMinor,
      platformFeeBps,
    )
    if (allocation.taxableMinor !== totals.taxableMinor) {
      throw internal('Order allocation disagreed with the computed totals.')
    }

    // --- write --------------------------------------------------------------
    const placedAt = new Date()
    let order: Order | null = null
    for (let attempt = 0; attempt < 5 && order === null; attempt += 1) {
      try {
        order = await tx.order.create({
          data: {
            number: generateOrderNumber(placedAt),
            buyerId: actor.id,
            // Status is a literal: a caller cannot create an order that is
            // already paid.
            status: 'NEW',
            currency,
            subtotalMinor: totals.subtotalMinor,
            discountMinor: totals.discountMinor,
            taxMinor: totals.taxMinor,
            totalMinor: totals.totalMinor,
            platformFeeMinor: allocation.platformFeeMinor,
            promoCode,
            taxRateBps: assessment.rateBps,
            taxNote: assessment.note,
            billingName: input.billingName?.trim() || null,
            billingCountry: assessment.countryCode,
            vatId: input.vatId?.trim() || null,
            placedAt,
          },
        })
      } catch (error) {
        if (!isUniqueViolation(error)) throw error
      }
    }
    if (!order) throw conflict('Could not allocate an order number. Please try again.')

    const items: OrderItem[] = []
    for (const [index, line] of priced.entries()) {
      const allocated = allocation.lines[index]
      items.push(
        await tx.orderItem.create({
          data: {
            orderId: order.id,
            kind: line.item.kind,
            sellerId: line.sellerId,
            trackId: line.item.trackId,
            optionId: line.item.optionId,
            servicePackageId: line.item.servicePackageId,
            titleSnapshot: line.title,
            quantity: line.item.quantity,
            unitPriceMinor: line.unitPriceMinor,
            // The item total is the discounted gross, so the items always sum
            // to what the buyer is charged before tax.
            totalMinor: allocated.grossMinor,
            currency,
            platformFeeMinor: allocated.platformFeeMinor,
            sellerNetMinor: allocated.sellerNetMinor,
          },
        }),
      )
    }

    await tx.cartItem.deleteMany({ where: { cartId: cart.id } })
    await tx.cart.update({ where: { id: cart.id }, data: { promoCode: null } })

    // The Payment row is created here so an order can never exist without one.
    // The provider intent is created afterwards by `payment-service`, outside
    // any transaction — holding row locks across a call to the PSP would keep
    // them for the duration of somebody else's outage.
    const payment = await tx.payment.create({
      data: {
        purpose: 'ORDER',
        status: 'REQUIRES_PAYMENT',
        provider: currentProviderName(),
        orderId: order.id,
        amountMinor: totals.totalMinor,
        currency,
        idempotencyKey: deriveIdempotencyKey({
          purpose: 'ORDER',
          subjectId: order.id,
          amountMinor: totals.totalMinor,
          currency,
          attempt: 1,
        }),
        metadata: { attempt: 1, source: 'checkout' },
      },
    })

    return {
      order,
      items,
      payment,
      totals,
      taxRequiresManualReview: assessment.requiresManualReview,
    }
  })
}

// ---------------------------------------------------------------------------
// Fulfilment
// ---------------------------------------------------------------------------

export interface FulfilmentResult {
  order: Order
  /** False when the event was a duplicate and the order was already fulfilled. */
  changed: boolean
  licenceIds: string[]
  projectIds: string[]
  rightsRecordIds: string[]
}

const PROJECT_NUMBER_PREFIX = 'ROR-P'

function generateProjectNumber(now: Date = new Date()): string {
  const raw = randomToken(24).replace(/[^a-zA-Z0-9]/g, '')
  const body = Array.from({ length: 8 }, (_, index) => {
    const code = raw.charCodeAt(index % raw.length) + index
    return NUMBER_ALPHABET[code % NUMBER_ALPHABET.length]
  }).join('')
  return `${PROJECT_NUMBER_PREFIX}-${now.getUTCFullYear()}-${body}`
}

/**
 * Fulfil a paid order.
 *
 * CALLED FROM THE VERIFIED PAYMENT WEBHOOK ONLY. It takes no actor because
 * there is no user on the other end — the authority is the provider's signed
 * event, which `payment-service` has already validated and recorded.
 *
 * Idempotent: a redelivered event finds the order already fulfilled and returns
 * `changed: false` rather than issuing a second set of licences.
 */
export async function onPaymentSucceeded(
  orderId: string,
  client: DbClient = db,
): Promise<FulfilmentResult> {
  const result = await inTransaction(client, async (tx) => {
    const order = await tx.order.findUnique({
      where: { id: orderId },
      include: {
        items: { include: { servicePackage: { include: { service: true } } } },
        payments: { select: { status: true } },
        buyer: { select: { id: true, displayName: true } },
      },
    })
    if (!order) throw notFound('Order not found.')

    // The payment row is the evidence. Without a captured payment this is not
    // a fulfilment, whatever called it.
    const captured = order.payments.some(
      (payment) =>
        payment.status === 'SUCCEEDED' ||
        payment.status === 'PARTIALLY_REFUNDED',
    )
    if (!captured) {
      throw preconditionFailed('This order has no captured payment, so it cannot be fulfilled.')
    }

    if (!['NEW', 'AWAITING_PAYMENT', 'PAID'].includes(order.status)) {
      return {
        order,
        changed: false,
        licenceIds: [] as string[],
        projectIds: [] as string[],
        rightsRecordIds: [] as string[],
        sellerIds: [] as string[],
        trackIds: [] as string[],
      }
    }

    const paidAt = order.paidAt ?? new Date()
    const claimed = await tx.order.updateMany({
      where: { id: order.id, status: { in: ['NEW', 'AWAITING_PAYMENT', 'PAID'] } },
      data: { status: 'PROCESSING', paidAt },
    })
    if (claimed.count !== 1) return {
      order: await tx.order.findUniqueOrThrow({ where: { id: order.id } }), changed: false,
      licenceIds: [] as string[], projectIds: [] as string[], rightsRecordIds: [] as string[],
      sellerIds: [] as string[], trackIds: [] as string[],
    }


    const licenceIds: string[] = []
    const projectIds: string[] = []
    const rightsRecordIds: string[] = []
    const trackIds: string[] = []

    for (const item of order.items) {
      if (item.kind === 'TRACK_LICENCE') {
        if (!item.trackId || !item.optionId) {
          throw internal('A licence order item is missing its track or tier.')
        }
        const licence = await issueLicence(
          'system',
          {
            trackId: item.trackId,
            optionId: item.optionId,
            holderId: order.buyerId,
            orderItemId: item.id,
            // The price comes from the order item — the only record of what was
            // actually charged for this line.
            priceMinor: item.totalMinor,
            currency: item.currency,
          },
          tx,
        )
        licenceIds.push(licence.id)
        trackIds.push(item.trackId)

        const record = await generateRightsRecord('LICENCE', { licenceId: licence.id }, tx)
        rightsRecordIds.push(record.id)
        continue
      }

      if (!item.servicePackageId || !item.servicePackage) {
        throw internal('A service order item is missing its package.')
      }
      const existingProject = await tx.project.findUnique({
        where: { orderItemId: item.id },
        select: { id: true },
      })
      if (existingProject) {
        projectIds.push(existingProject.id)
        continue
      }

      const pack = item.servicePackage
      const project = await tx.project.create({
        data: {
          number: generateProjectNumber(paidAt),
          // Quantity lives in the title because `Project` is one-to-one with an
          // order item in the schema; two sessions bought together are one
          // project with the quantity stated, not a silently dropped unit.
          title:
            item.quantity > 1
              ? `${pack.service.title} — ${pack.name} ×${item.quantity}`
              : `${pack.service.title} — ${pack.name}`,
          brief: pack.description,
          status: 'ACCEPTED',
          clientId: order.buyerId,
          providerId: item.sellerId,
          serviceId: pack.serviceId,
          packageId: pack.id,
          orderItemId: item.id,
          budgetMinor: item.totalMinor,
          currency: item.currency,
          deliveryDays: pack.deliveryDays,
          revisionsAllowed: pack.revisions,
          acceptedAt: paidAt,
          dueAt: new Date(paidAt.getTime() + pack.deliveryDays * 24 * 60 * 60 * 1000),
        },
      })
      projectIds.push(project.id)
    }

    // Licences are delivered the moment they are issued; a service order is
    // work that has yet to happen.
    const nextStatus: OrderStatus = order.items.every((item) => item.kind === 'TRACK_LICENCE')
      ? 'DELIVERED'
      : 'PROCESSING'

    const fulfilled = await tx.order.update({
      where: { id: order.id },
      data: { status: nextStatus },
    })

    const outbox = new DatabaseQueue({ client: tx })
    await outbox.enqueue('orders.notify', { orderId: order.id }, { jobId: `order-notify-${order.id}` })
    if (trackIds.length) await outbox.enqueue('search.index.refresh', { entity: 'track', ids: trackIds },
      { jobId: `order-fulfilled-${order.id}` })

    return {
      order: fulfilled,
      changed: true,
      licenceIds,
      projectIds,
      rightsRecordIds,
      sellerIds: [...new Set(order.items.map((item) => item.sellerId))],
      trackIds,
    }
  })


  return {
    order: result.order,
    changed: result.changed,
    licenceIds: result.licenceIds,
    projectIds: result.projectIds,
    rightsRecordIds: result.rightsRecordIds,
  }
}

/** Durable post-fulfilment delivery. External mail remains at-least-once. */
export async function notifyFulfilledOrder(orderId: string, client: DbClient = db): Promise<void> {
  const order = await client.order.findUnique({ where: { id: orderId }, include: { items: { select: { sellerId: true } } } })
  if (!order || !['PROCESSING', 'DELIVERED', 'COMPLETED'].includes(order.status)) throw preconditionFailed('This order is not fulfilled.')
  await notifyOrderPaid(order, [...new Set(order.items.map((item) => item.sellerId))], client)
}

async function notifyOrderPaid(
  order: Order,
  sellerIds: string[],
  client: DbClient,
): Promise<void> {
  const buyer = await client.user.findUnique({
    where: { id: order.buyerId },
    select: { displayName: true },
  })
  const itemCount = await client.orderItem.count({ where: { orderId: order.id } })
  const currency: Currency = isCurrency(order.currency) ? order.currency : 'EUR'

  await notify(order.buyerId, {
    group: 'PAYMENTS',
    type: 'order.paid',
    title: `Order ${order.number} is confirmed`,
    body: 'Your licences and downloads are ready in your library.',
    linkUrl: notificationLink.order(order.id),
    data: { orderId: order.id, number: order.number },
    email: {
      template: 'paymentConfirmation',
      data: {
        displayName: buyer?.displayName ?? 'there',
        orderReference: order.number,
        total: { amountMinor: order.totalMinor, currency },
        itemCount,
        receiptUrl: `/orders/${order.id}`,
      },
    },
  })

  for (const sellerId of sellerIds) {
    const soldItems = await client.orderItem.findMany({
      where: { orderId: order.id, sellerId },
      select: { titleSnapshot: true, sellerNetMinor: true },
    })
    const netMinor = soldItems.reduce((total, item) => total + item.sellerNetMinor, 0)
    await notify(sellerId, {
      group: 'PAYMENTS',
      type: 'order.sale',
      title: soldItems.length === 1 ? `You sold ${soldItems[0].titleSnapshot}` : 'You made a sale',
      body: `${soldItems.length} item${soldItems.length === 1 ? '' : 's'} sold. Your share is being prepared for payout.`,
      linkUrl: notificationLink.sales(),
      data: { orderId: order.id, netMinor, currency },
    })
  }
}

// ---------------------------------------------------------------------------
// Status changes
// ---------------------------------------------------------------------------

export interface UpdateOrderStatusInput {
  orderId: string
  status: OrderStatus
  reason?: string
}

/**
 * Move an order through the machine by hand.
 *
 * Payment-driven transitions are not reachable here — `PAID` comes from the
 * webhook and nowhere else. What is left is the human part of the lifecycle:
 * a seller marking work delivered, a buyer completing or disputing an order,
 * and staff correcting either.
 */
export async function updateOrderStatus(
  actor: SessionUser,
  input: UpdateOrderStatusInput,
  client: DbClient = db,
): Promise<Order> {
  const isStaff = hasStaffRole(actor, 'SUPPORT')
  const order = await client.order.findFirst({
    where: {
      id: input.orderId,
      ...(isStaff ? {} : { OR: [{ buyerId: actor.id }, { items: { some: { sellerId: actor.id } } }] }),
    },
    include: { items: { select: { sellerId: true } } },
  })
  if (!order) throw notFound('Order not found.')

  const isBuyer = order.buyerId === actor.id
  const isSeller = order.items.some((item) => item.sellerId === actor.id)

  if (!isStaff) {
    if (input.status === 'DELIVERED' && !isSeller) {
      throw forbidden('Only the seller can mark this order delivered.')
    }
    if (input.status === 'COMPLETED' && !isBuyer) {
      throw forbidden('Only the buyer can complete an order.')
    }
    if (!['DELIVERED', 'COMPLETED', 'DISPUTED', 'CANCELLED'].includes(input.status)) {
      throw forbidden('That status can only be set by Roro support or by the payment provider.')
    }
    if (input.status === 'CANCELLED' && !(isBuyer && order.status === 'NEW')) {
      throw forbidden('An order can only be cancelled before payment.')
    }
  }

  assertTransition(order.status, input.status)

  return inTransaction(client, async (tx) => {
    // The guard repeats the status we decided on, so a concurrent transition
    // loses the race instead of overwriting it.
    const claimed = await tx.order.updateMany({
      where: { id: order.id, status: order.status },
      data: {
        status: input.status,
        ...(input.status === 'COMPLETED' ? { completedAt: new Date() } : {}),
      },
    })
    if (claimed.count === 0) {
      throw conflict('This order changed while the update was being applied.')
    }
    return tx.order.findUniqueOrThrow({ where: { id: order.id } })
  })
}

export interface RefundOrderInput {
  orderId: string
  /** Omit for a full refund of everything still held. */
  amountMinor?: number
  reason: string
}

/**
 * Refund an order.
 *
 * Staff-only, and delegated to `payment-service` — refunds move money out of
 * the platform, so there is exactly one implementation of that and it is not
 * this file. A full refund revokes the licences the order issued: the rights
 * they granted were conditional on the fee, and the issued rights record stays
 * as the evidence that they once existed.
 */
export async function refundOrder(
  actor: SessionUser,
  input: RefundOrderInput,
  client: DbClient = db,
): Promise<Order> {
  if (!hasStaffRole(actor, 'SUPPORT')) {
    throw forbidden('Refunds are issued by Roro support.')
  }
  const reason = input.reason.trim()
  if (reason.length < 3) throw badRequest('Give a reason for the refund.')

  const order = await client.order.findUnique({
    where: { id: input.orderId },
    include: { payments: true },
  })
  if (!order) throw notFound('Order not found.')

  const payment = order.payments.find(
    (row) => row.status === 'SUCCEEDED' || row.status === 'PARTIALLY_REFUNDED',
  )
  if (!payment) throw preconditionFailed('This order has no refundable payment.')

  const amountMinor = input.amountMinor ?? payment.amountMinor - payment.refundedMinor
  const updatedPayment = await refundPayment(
    actor,
    { paymentId: payment.id, amountMinor, reason },
    client,
  )

  if (updatedPayment.status === 'REFUNDED') {
    const licences = await client.licence.findMany({
      where: { orderItem: { orderId: order.id }, status: 'ACTIVE' },
      select: { id: true },
    })
    for (const licence of licences) {
      await revokeLicence(actor, licence.id, `Order ${order.number} refunded: ${reason}`, client)
    }
  }

  return client.order.findUniqueOrThrow({ where: { id: order.id } })
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

const orderItemInclude = {
  track: { select: { id: true, slug: true, title: true, artworkAssetId: true } },
  option: { select: { id: true, name: true, includesStems: true } },
  servicePackage: { select: { id: true, name: true, tier: true, service: { select: { id: true, slug: true, title: true } } } },
  seller: { select: { id: true, handle: true, displayName: true } },
  licence: { select: { id: true, number: true, status: true } },
  project: { select: { id: true, number: true, status: true } },
} satisfies Prisma.OrderItemInclude

export type OrderItemDetail = Prisma.OrderItemGetPayload<{ include: typeof orderItemInclude }>

export interface OrderDetail {
  order: Order
  items: OrderItemDetail[]
  payments: Array<Pick<Payment, 'id' | 'status' | 'amountMinor' | 'currency' | 'refundedMinor'>>
  /** True when the viewer is a seller only — they see their own lines. */
  isSellerView: boolean
}

/**
 * One order, for a buyer, a seller of one of its items, or staff.
 *
 * A seller sees only their own lines: the query filters by `sellerId` rather
 * than loading the order and hiding rows afterwards, so another seller's prices
 * never reach the process at all.
 */
export async function getOrder(
  actor: SessionUser,
  orderId: string,
  client: DbClient = db,
): Promise<OrderDetail> {
  const isStaff = hasStaffRole(actor, 'SUPPORT')
  const order = await client.order.findFirst({
    where: {
      id: orderId,
      ...(isStaff ? {} : { OR: [{ buyerId: actor.id }, { items: { some: { sellerId: actor.id } } }] }),
    },
  })
  if (!order) throw notFound('Order not found.')

  const isBuyer = order.buyerId === actor.id
  const isSellerView = !isStaff && !isBuyer

  const items = await client.orderItem.findMany({
    where: { orderId: order.id, ...(isSellerView ? { sellerId: actor.id } : {}) },
    include: orderItemInclude,
    orderBy: { createdAt: 'asc' },
  })

  const payments =
    isBuyer || isStaff
      ? await client.payment.findMany({
          where: { orderId: order.id },
          select: { id: true, status: true, amountMinor: true, currency: true, refundedMinor: true },
        })
      : []

  return { order, items, payments, isSellerView }
}

export interface ListOrdersInput {
  status?: OrderStatus
  cursor?: string
  limit?: number
}

export interface OrderPage {
  items: Array<Order & { items: OrderItemDetail[] }>
  nextCursor: string | null
}

export async function listOrdersForBuyer(
  actor: SessionUser,
  input: ListOrdersInput = {},
  client: DbClient = db,
): Promise<OrderPage> {
  const limit = Math.min(Math.max(input.limit ?? 20, 1), 100)
  const rows = await client.order.findMany({
    where: { buyerId: actor.id, ...(input.status ? { status: input.status } : {}) },
    include: { items: { include: orderItemInclude } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
    ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
  })

  const hasMore = rows.length > limit
  const page = hasMore ? rows.slice(0, limit) : rows
  return { items: page, nextCursor: hasMore ? (page[page.length - 1]?.id ?? null) : null }
}

export interface SaleLine {
  orderId: string
  orderNumber: string
  orderStatus: OrderStatus
  placedAt: Date | null
  paidAt: Date | null
  item: OrderItemDetail
}

export interface SalesPage {
  items: SaleLine[]
  nextCursor: string | null
  /** Totals for the returned page only — never a lifetime figure by accident. */
  pageGrossMinor: number
  pageNetMinor: number
}

/**
 * A seller's sales ledger. Scoped to their own order items by predicate, so a
 * shared order never leaks another seller's line.
 */
export async function listSalesForSeller(
  actor: SessionUser,
  input: ListOrdersInput = {},
  client: DbClient = db,
): Promise<SalesPage> {
  const limit = Math.min(Math.max(input.limit ?? 20, 1), 100)
  const rows = await client.orderItem.findMany({
    where: {
      sellerId: actor.id,
      ...(input.status
        ? { order: { status: input.status } }
        : // Unpaid orders are not sales; showing them as such would inflate a
          // seller's dashboard with money that may never arrive.
          { order: { status: { in: ['PAID', 'PROCESSING', 'DELIVERED', 'COMPLETED', 'DISPUTED', 'REFUNDED'] } } }),
    },
    include: {
      ...orderItemInclude,
      order: { select: { id: true, number: true, status: true, placedAt: true, paidAt: true } },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
    ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
  })

  const hasMore = rows.length > limit
  const page = hasMore ? rows.slice(0, limit) : rows

  return {
    items: page.map((row) => {
      const { order, ...item } = row
      return {
        orderId: order.id,
        orderNumber: order.number,
        orderStatus: order.status,
        placedAt: order.placedAt,
        paidAt: order.paidAt,
        item: item as OrderItemDetail,
      }
    }),
    nextCursor: hasMore ? (page[page.length - 1]?.id ?? null) : null,
    pageGrossMinor: page.reduce((total, row) => total + row.totalMinor, 0),
    pageNetMinor: page.reduce((total, row) => total + row.sellerNetMinor, 0),
  }
}

// ---------------------------------------------------------------------------
// Delivery
// ---------------------------------------------------------------------------

export interface OrderDownload {
  orderItemId: string
  licenceId: string
  licenceNumber: string
  title: string
  assetId: string
  kind: 'MASTER' | 'STEM'
  label: string
  grantId: string
  /** Returned once, for the download URL. Never stored in plaintext. */
  token: string
  expiresAt: Date
}

/**
 * Issue download grants for what an order actually bought.
 *
 * Three deliberate choices here:
 *
 *   * **Minted on demand, not at payment time.** A short-lived token created
 *     minutes earlier and left sitting in a queue or an inbox is a live
 *     credential nobody is watching. The buyer asks, the grant is issued.
 *   * **Entitlement and grant share one transaction.** The licence rows are
 *     read and the grants written inside the same transaction, so a grant can
 *     never outlive the entitlement it was issued against.
 *   * **System-issued.** A buyer does not own the producer's master, so the
 *     actor-checked `issueDownloadGrant` would rightly refuse them. The
 *     entitlement being relied on is the ACTIVE licence on a paid order, which
 *     is checked in the predicate above — `issueSystemDownloadGrant` records
 *     the licence id as the reason for the grant.
 */
export async function getOrderDownloads(
  actor: SessionUser,
  orderId: string,
  client: DbClient = db,
): Promise<OrderDownload[]> {
  return inTransaction(client, async (tx) => {
    const order = await tx.order.findFirst({
      where: { id: orderId, buyerId: actor.id },
      select: { id: true, number: true, status: true },
    })
    if (!order) throw notFound('Order not found.')
    if (!['PAID', 'PROCESSING', 'DELIVERED', 'COMPLETED', 'DISPUTED'].includes(order.status)) {
      throw preconditionFailed('This order has no downloads yet.')
    }

    const licences = await tx.licence.findMany({
      where: { orderItem: { orderId: order.id }, holderId: actor.id, status: 'ACTIVE' },
      include: {
        option: { select: { includesStems: true } },
        track: {
          select: {
            id: true,
            title: true,
            masterAssetId: true,
            stems: { select: { id: true, assetId: true, name: true }, orderBy: { position: 'asc' } },
          },
        },
      },
    })

    const downloads: OrderDownload[] = []
    for (const licence of licences) {
      const wanted: Array<{ assetId: string; kind: 'MASTER' | 'STEM'; label: string }> = []
      if (licence.track.masterAssetId) {
        wanted.push({ assetId: licence.track.masterAssetId, kind: 'MASTER', label: 'Master' })
      }
      // Stems are delivered only where the tier actually includes them.
      if (licence.option?.includesStems) {
        for (const stem of licence.track.stems) {
          wanted.push({ assetId: stem.assetId, kind: 'STEM', label: stem.name })
        }
      }

      for (const asset of wanted) {
        const issued = await issueSystemDownloadGrant(
          {
            assetId: asset.assetId,
            userId: actor.id,
            reason: `Licence ${licence.number} (order ${order.number})`,
            licenceId: licence.id,
          },
          tx,
        )
        downloads.push({
          orderItemId: licence.orderItemId ?? '',
          licenceId: licence.id,
          licenceNumber: licence.number,
          title: licence.track.title,
          assetId: asset.assetId,
          kind: asset.kind,
          label: asset.label,
          grantId: issued.grant.id,
          token: issued.token,
          expiresAt: issued.expiresAt,
        })
      }
    }

    return downloads
  })
}

export type { Project }
