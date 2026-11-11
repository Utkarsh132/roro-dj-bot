import 'server-only'
import { randomUUID } from 'node:crypto'
import { db, type DbClient } from '@/lib/db'
import { conflict, notFound } from '@/lib/errors'

/** Durable, expiring ownership shared by payment and publishing receivers. */
export async function withWebhookLease<T>(
  id: string,
  options: { client?: DbClient; now?: () => Date; leaseMs?: number; assertJobLease?: () => Promise<void> },
  act: (assertLease: () => Promise<void>) => Promise<T>,
): Promise<{ outcome: 'processed'; result: T } | { outcome: 'skipped' | 'busy' }> {
  const client = options.client ?? db
  const now = options.now ?? (() => new Date())
  const leaseMs = options.leaseMs ?? 120_000
  const token = randomUUID()
  const at = now()
  const claimed = await client.webhookEvent.updateMany({
    where: { id, OR: [
      { status: { in: ['RECEIVED', 'FAILED'] } },
      { status: 'PROCESSING', leaseExpiresAt: { lte: at } },
      { status: 'PROCESSING', leaseExpiresAt: null, receivedAt: { lte: new Date(at.getTime() - leaseMs) } },
    ] },
    data: { status: 'PROCESSING', leaseToken: token, leaseExpiresAt: new Date(at.getTime() + leaseMs), attempts: { increment: 1 } },
  })
  if (!claimed.count) {
    const known = await client.webhookEvent.findUnique({ where: { id } })
    if (!known) throw notFound('Webhook event not found.')
    return { outcome: known.status === 'PROCESSED' ? 'skipped' : 'busy' }
  }
  const where = () => ({ id, status: 'PROCESSING', leaseToken: token, leaseExpiresAt: { gt: now() } })
  let lost = false
  let renewing = false
  let renewal: Promise<void> = Promise.resolve()
  const assertLease = async () => {
    await options.assertJobLease?.()
    if (lost || !await client.webhookEvent.findFirst({ where: where(), select: { id: true } })) {
      lost = true
      throw conflict('This webhook processing lease has ended. Please retry.')
    }
  }
  const timer = setInterval(() => {
    if (renewing) return
    renewing = true
    renewal = (async () => {
      try {
        const changed = await client.webhookEvent.updateMany({ where: where(), data: { leaseExpiresAt: new Date(now().getTime() + leaseMs) } })
        if (changed.count !== 1) lost = true
      } catch { lost = true } finally { renewing = false }
    })()
  }, Math.max(10, Math.min(30_000, Math.floor(leaseMs / 3))))
  timer.unref?.()
  try {
    await assertLease()
    const result = await act(assertLease)
    await assertLease()
    const saved = await client.webhookEvent.updateMany({ where: where(), data: {
      status: 'PROCESSED', processedAt: now(), error: null, leaseToken: null, leaseExpiresAt: null,
    } })
    if (saved.count !== 1) throw conflict('Webhook completion ownership changed. Please retry.')
    return { outcome: 'processed', result }
  } catch (error) {
    await client.webhookEvent.updateMany({ where: where(), data: {
      status: 'FAILED', error: 'Webhook processing failed; recovery pending.', leaseToken: null, leaseExpiresAt: null,
    } }).catch(() => undefined)
    throw error
  } finally { clearInterval(timer); await renewal }
}
