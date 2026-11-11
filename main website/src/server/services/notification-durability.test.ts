import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DbClient } from '@/lib/db'
import { beginCommitHooks, discardCommitHooks, takeCommitHooks } from '@/lib/transaction-hooks'

const fakes = vi.hoisted(() => ({ publish: vi.fn(), email: vi.fn() }))
vi.mock('@/lib/realtime', () => ({ channels: { user: (id: string) => `user:${id}` }, publish: fakes.publish }))
vi.mock('./email-service', () => ({ sendTemplatedEmail: fakes.email }))
import { notify } from './notification-service'

function fakeDatabase() {
  const rows: unknown[] = []
  const tx = {
    notificationPreference: { findUnique: async () => null },
    user: { findUnique: async () => ({ email: 'synthetic@example.invalid', deletedAt: null }) },
    notification: { create: async ({ data }: { data: Record<string, unknown> }) => {
      const row = { id: `notification-${rows.length}`, createdAt: new Date(), ...data }; rows.push(row); return row
    } },
  }
  const client = { ...tx, $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
    const count = rows.length
    try { return await fn(tx) } catch (error) { rows.splice(count); throw error }
  } }
  return { client: client as unknown as DbClient, tx: tx as unknown as DbClient, rows }
}
const input = { group: 'PAYMENTS' as const, type: 'synthetic.order.paid', title: 'Synthetic confirmation',
  email: { template: 'passwordReset' as const, data: { displayName: 'Synthetic', resetUrl: '/synthetic', expiresInMinutes: 15 } } }
beforeEach(() => { fakes.publish.mockReset().mockResolvedValue(undefined); fakes.email.mockReset().mockResolvedValue({ outcome: 'QUEUED' }) })

describe('notification durable delivery boundary', () => {
  it('rolls back notification creation when its email job cannot be recorded', async () => {
    const db = fakeDatabase(); fakes.email.mockRejectedValue(new Error('synthetic durable insertion failure'))
    await expect(notify('synthetic-user', input, db.client)).rejects.toThrow('durable insertion')
    expect(db.rows).toHaveLength(0); expect(fakes.publish).not.toHaveBeenCalled()
  })
  it('publishes only after its own transaction has committed', async () => {
    const db = fakeDatabase()
    fakes.email.mockImplementation(async () => { expect(fakes.publish).not.toHaveBeenCalled(); return { outcome: 'QUEUED' } })
    await notify('synthetic-user', input, db.client)
    expect(db.rows).toHaveLength(1); expect(fakes.publish).toHaveBeenCalledTimes(1)
  })
  it('does not emit a speculative private notification from a rolled-back outer transaction', async () => {
    const db = fakeDatabase(); beginCommitHooks(db.tx)
    await notify('synthetic-user', input, db.tx)
    expect(fakes.publish).not.toHaveBeenCalled()
    discardCommitHooks(db.tx)
    expect(takeCommitHooks(db.tx)).toHaveLength(0)
    expect(fakes.publish).not.toHaveBeenCalled()
  })
})
