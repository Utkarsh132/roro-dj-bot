import 'server-only'
import { db, type DbClient } from '@/lib/db'
import { DatabaseQueue } from '@/lib/queue/db-queue'

/** Bounded recovery from recorded checkpoints; no new payment authorization. */
export async function reconcileFinancialWork(options: { client?: DbClient; limit?: number; now?: Date } = {}) {
  const client = options.client ?? db
  const limit = Math.min(100, Math.max(1, options.limit ?? 25))
  const now = options.now ?? new Date()
  const queue = new DatabaseQueue({ client })
  const events = await client.webhookEvent.findMany({ where: {
    rawBody: { not: null }, OR: [
      { status: { in: ['RECEIVED', 'FAILED'] } },
      { status: 'PROCESSING', leaseExpiresAt: { lte: now } },
      { status: 'PROCESSING', leaseExpiresAt: null, receivedAt: { lte: new Date(now.getTime() - 120_000) } },
    ],
  }, orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }], take: limit })
  for (const event of events) await queue.enqueue(
    event.provider === 'publishing' ? 'publishing.webhook.process' : 'payments.webhook.process',
    { webhookEventId: event.id }, { jobId: `recover-webhook-${event.id}-${event.attempts}` },
  )
  const orders = await client.order.findMany({ where: {
    status: 'PAID', payments: { some: { status: { in: ['SUCCEEDED', 'PARTIALLY_REFUNDED'] } } },
  }, orderBy: [{ paidAt: 'asc' }, { id: 'asc' }], take: limit, select: { id: true } })
  for (const order of orders) await queue.enqueue('orders.fulfill', { orderId: order.id },
    { jobId: `recover-order-${order.id}-${Math.floor(now.getTime() / 900_000)}` })
  const distributions = await client.royaltyDistribution.findMany({ where: {
    status: 'RECORDED', allocations: { some: { state: 'PAYABLE', userId: { not: null } } },
  }, orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }], take: limit, select: { id: true } })
  for (const distribution of distributions) await queue.enqueue('publishing.payout.instruct',
    { distributionId: distribution.id }, { jobId: `publishing-payout-${distribution.id}` })
  return { webhooks: events.length, orders: orders.length, distributions: distributions.length }
}
