import { describe, expect, it, vi } from 'vitest'
import type { DbClient } from '@/lib/db'
import { sha256Base64Url, verifyPassword } from '@/lib/crypto'

vi.mock('./email-service', () => ({ sendTemplatedEmail: vi.fn() }))
vi.mock('./search-service', () => ({ indexEntity: vi.fn() }))
vi.mock('@/lib/badges', () => ({ syncBadges: vi.fn() }))

import { resetPassword, resetPasswordByCode } from './auth-service'

const token = 'synthetic-reset-link-with-at-least-32-characters'
const password = 'new-synthetic-password-123'
const code = '456789'

type State = {
  passwordHash: string
  consumedAt: Date | null
  expiresAt: Date
  revokedAt: Date | null
  attempts: number
}

// A transaction fixture with commit/rollback and serialized claim semantics.
// Faults occur after the claim, so the test catches the old split transaction.
function fixture() {
  let state: State = { passwordHash: 'original-hash', consumedAt: null,
    expiresAt: new Date(Date.now() + 60_000), revokedAt: null, attempts: 0 }
  let failAt: 'password' | 'revocation' | null = null
  let lock = Promise.resolve()
  const make = (read: () => State) => ({
    user: {
      findUnique: async () => ({ id: 'disposable-user' }),
      update: async ({ data }: { data: { passwordHash: string } }) => {
        if (failAt === 'password') throw new Error('synthetic password write failure')
        read().passwordHash = data.passwordHash
        return { id: 'disposable-user' }
      },
    },
    emailToken: {
      findUnique: async ({ where }: { where: { tokenHash?: string; id?: string } }) =>
        where.tokenHash && where.tokenHash !== sha256Base64Url(token) ? null : {
          id: 'synthetic-token', userId: 'disposable-user', newEmail: null, purpose: 'PASSWORD_RESET',
          consumedAt: read().consumedAt, expiresAt: read().expiresAt,
        },
      findFirst: async () => read().consumedAt || read().expiresAt.getTime() <= Date.now() ? null : {
        id: 'synthetic-token', codeHash: sha256Base64Url(code), attempts: read().attempts,
      },
      update: async () => { read().attempts += 1; return {} },
      updateMany: async ({ where, data }: { where: { expiresAt?: { gt: Date }; attempts?: { lt: number } }; data: { consumedAt?: Date; attempts?: { increment: number } } }) => {
        if (read().consumedAt || where.expiresAt && read().expiresAt <= where.expiresAt.gt
          || where.attempts && read().attempts >= where.attempts.lt) return { count: 0 }
        if (data.consumedAt) read().consumedAt = data.consumedAt
        if (data.attempts) read().attempts += data.attempts.increment
        return { count: 1 }
      },
    },
    session: {
      updateMany: async ({ data }: { data: { revokedAt: Date } }) => {
        if (failAt === 'revocation') throw new Error('synthetic revocation failure')
        read().revokedAt = data.revokedAt
        return { count: 2 }
      },
    },
  })
  const client = {
    ...make(() => state),
    $transaction: async <T>(fn: (tx: DbClient) => Promise<T>) => {
      const predecessor = lock
      let release!: () => void
      lock = new Promise<void>(resolve => { release = resolve })
      await predecessor
      const snapshot = structuredClone(state)
      try {
        const result = await fn(make(() => snapshot) as unknown as DbClient)
        state = snapshot
        return result
      } finally { release() }
    },
  } as unknown as DbClient
  return { client, read: () => state, fail: (at: typeof failAt) => { failAt = at } }
}

describe('atomic password recovery', () => {
  it.each(['password', 'revocation'] as const)('rolls back token, password and sessions on %s failure, then permits retry', async failure => {
    const test = fixture()
    test.fail(failure)
    await expect(resetPassword({ token, newPassword: password }, test.client)).rejects.toThrow('synthetic')
    expect(test.read()).toMatchObject({ consumedAt: null, passwordHash: 'original-hash', revokedAt: null })
    test.fail(null)
    await resetPassword({ token, newPassword: password }, test.client)
    expect(test.read().consumedAt).toBeInstanceOf(Date)
    expect(test.read().revokedAt).toBeInstanceOf(Date)
    expect(await verifyPassword(password, test.read().passwordHash)).toBe(true)
  })

  it('admits exactly one simultaneous use and refuses later replay', async () => {
    const test = fixture()
    const results = await Promise.allSettled([
      resetPassword({ token, newPassword: password }, test.client),
      resetPassword({ token, newPassword: 'another-synthetic-password' }, test.client),
    ])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter(result => result.status === 'rejected')).toHaveLength(1)
    await expect(resetPassword({ token, newPassword: password }, test.client)).rejects.toMatchObject({ status: 400 })
  })

  it('refuses expired and unknown links without changing account data', async () => {
    const test = fixture()
    test.read().expiresAt = new Date(0)
    await expect(resetPassword({ token, newPassword: password }, test.client)).rejects.toMatchObject({ status: 400 })
    await expect(resetPassword({ token: 'unknown-reset-token', newPassword: password }, test.client)).rejects.toMatchObject({ status: 400 })
    expect(test.read()).toMatchObject({ consumedAt: null, passwordHash: 'original-hash', revokedAt: null })
  })

  it('keeps code attempts durable but rolls back a failed successful-code transition', async () => {
    const test = fixture()
    test.fail('revocation')
    await expect(resetPasswordByCode('disposable@example.test', code, password, test.client)).rejects.toThrow('synthetic')
    expect(test.read()).toMatchObject({ attempts: 1, consumedAt: null, passwordHash: 'original-hash', revokedAt: null })
    test.fail(null)
    await resetPasswordByCode('disposable@example.test', code, password, test.client)
    expect(test.read().attempts).toBe(2)
    expect(test.read().consumedAt).toBeInstanceOf(Date)
    expect(test.read().revokedAt).toBeInstanceOf(Date)
  })

  it('records a wrong code without claiming a reset token or changing the password', async () => {
    const test = fixture()
    await expect(resetPasswordByCode('disposable@example.test', '000000', password, test.client)).rejects.toMatchObject({ status: 400 })
    expect(test.read()).toMatchObject({ attempts: 1, consumedAt: null, passwordHash: 'original-hash', revokedAt: null })
  })
})
