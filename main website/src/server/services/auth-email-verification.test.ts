import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DbClient } from '@/lib/db'
import { sha256Base64Url } from '@/lib/crypto'

const mocks = vi.hoisted(() => ({ email: vi.fn(), index: vi.fn() }))
vi.mock('@/lib/auth', () => ({ issueSession: vi.fn(), setSessionCookies: vi.fn(), destroySession: vi.fn() }))
vi.mock('@/lib/rate-limit', () => ({ enforceRateLimit: vi.fn() }))
vi.mock('./email-service', () => ({ sendTemplatedEmail: mocks.email }))
vi.mock('./search-service', () => ({ indexEntity: mocks.index }))
vi.mock('@/lib/badges', () => ({ syncBadges: vi.fn() }))
import { MAX_CODE_ATTEMPTS, verifyEmail, verifyEmailByCode } from './auth-service'

const email = 'synthetic-verification@test.invalid'
const link = 'synthetic-verification-link-not-a-real-token'
const code = '123456'
function deferred() { let release!: () => void; const promise = new Promise<void>(r => { release = r }); return { promise, release } }

function fixture() {
  let state = {
    user: { id: 'synthetic-user', email, emailNormalized: email, displayName: 'Synthetic', handleDisplay: 'Synthetic', deletedAt: null as Date | null, emailVerifiedAt: null as Date | null, status: 'PENDING_VERIFICATION' },
    token: { id: 'synthetic-token', userId: 'synthetic-user', purpose: 'VERIFY_EMAIL', tokenHash: sha256Base64Url(link), codeHash: sha256Base64Url(code), newEmail: null, consumedAt: null as Date | null, expiresAt: new Date(Date.now() + 60_000), attempts: 0 },
  }
  let lock = Promise.resolve()
  let beforeUserWrite: (() => void) | null = null
  let reads = 0
  let staleReaders = 0
  const allReads = deferred()
  const releaseReads = deferred()
  const tokenMatches = (where: { id?: string; tokenHash?: string; consumedAt?: null; expiresAt?: { gt: Date }; attempts?: { lt: number } }) =>
    (!where.id || where.id === state.token.id) && (!where.tokenHash || where.tokenHash === state.token.tokenHash)
    && (where.consumedAt !== null || state.token.consumedAt === null)
    && (!where.expiresAt || state.token.expiresAt > where.expiresAt.gt)
    && (!where.attempts || state.token.attempts < where.attempts.lt)
  const make = () => ({
    user: {
      findUnique: async () => ({ ...state.user }),
      updateMany: async ({ where, data }: { where: { deletedAt?: null; emailVerifiedAt?: null; status?: string }; data: Record<string, unknown> }) => {
        beforeUserWrite?.(); beforeUserWrite = null
        if (state.user.deletedAt || (where.emailVerifiedAt === null && state.user.emailVerifiedAt !== null) || (where.status && state.user.status !== where.status)) return { count: 0 }
        Object.assign(state.user, data); return { count: 1 }
      },
    },
    emailToken: {
      findUnique: async ({ where }: { where: { id?: string; tokenHash?: string } }) => tokenMatches(where) ? { ...state.token } : null,
      findFirst: async () => {
        const snapshot = { ...state.token }
        if (staleReaders) { reads++; if (reads === staleReaders) allReads.release(); await releaseReads.promise }
        return snapshot
      },
      // Retain the old update API so this regression would expose an
      // unconditional implementation exceeding the five-attempt ceiling.
      update: async () => { state.token.attempts++; return { ...state.token } },
      updateMany: async ({ where, data }: { where: Parameters<typeof tokenMatches>[0]; data: { consumedAt?: Date; attempts?: { increment: number } } }) => {
        if (!tokenMatches(where)) return { count: 0 }
        if (data.attempts) state.token.attempts += data.attempts.increment
        if (data.consumedAt) state.token.consumedAt = data.consumedAt
        return { count: 1 }
      },
    },
  })
  const client = { ...make(), $transaction: async <T>(action: (tx: DbClient) => Promise<T>) => {
    const previous = lock; const next = deferred(); lock = next.promise; await previous
    const before = structuredClone(state)
    try { return await action(make() as unknown as DbClient) } catch (error) { state = before; throw error } finally { next.release() }
  } }
  return { client: client as unknown as DbClient, state: () => state,
    beforeWrite: (action: () => void) => { beforeUserWrite = action },
    staleReads: (count: number) => { staleReaders = count }, allReads: allReads.promise, releaseReads: releaseReads.release }
}
beforeEach(() => { vi.clearAllMocks(); mocks.email.mockResolvedValue(undefined); mocks.index.mockResolvedValue(undefined) })

describe('atomic verification and code attempt reservations', () => {
  it('permits only five guesses when twelve requests all read the same stale attempt count', async () => {
    const f = fixture(); f.staleReads(12)
    const requests = Array.from({ length: 12 }, () => expect(verifyEmailByCode(email, '999999', f.client)).rejects.toMatchObject({ code: 'BAD_REQUEST' }))
    await f.allReads; f.releaseReads(); await Promise.all(requests)
    expect(f.state().token.attempts).toBe(MAX_CODE_ATTEMPTS)
    expect(f.state().user.emailVerifiedAt).toBeNull(); expect(mocks.email).not.toHaveBeenCalled()
  })
  it('accepts a correct fifth guess, verifies once and refuses reuse', async () => {
    const f = fixture()
    for (let i = 0; i < MAX_CODE_ATTEMPTS - 1; i++) await expect(verifyEmailByCode(email, '999999', f.client)).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    expect((await verifyEmailByCode(email, code, f.client)).status).toBe('ACTIVE')
    expect(f.state().token.attempts).toBe(MAX_CODE_ATTEMPTS)
    await expect(verifyEmailByCode(email, code, f.client)).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    expect(mocks.email).toHaveBeenCalledOnce()
  })
  it.each(['link', 'code'])('rolls back %s consumption and verification when the durable welcome job fails', async method => {
    const f = fixture(); mocks.email.mockRejectedValueOnce(new Error('synthetic durable welcome failure'))
    const verify = () => method === 'link' ? verifyEmail(link, f.client) : verifyEmailByCode(email, code, f.client)
    await expect(verify()).rejects.toThrow('durable welcome failure')
    expect(f.state().token.consumedAt).toBeNull(); expect(f.state().user.emailVerifiedAt).toBeNull(); expect(f.state().user.status).toBe('PENDING_VERIFICATION')
    expect(f.state().token.attempts).toBe(method === 'code' ? 1 : 0)
    await verify(); expect(f.state().token.consumedAt).toBeInstanceOf(Date); expect(f.state().user.status).toBe('ACTIVE')
  })
  it.each(['SUSPENDED', 'DEACTIVATED', 'RESTRICTED'])('records verification without lifting a concurrent %s transition', async status => {
    const f = fixture(); f.beforeWrite(() => { f.state().user.status = status })
    expect((await verifyEmail(link, f.client)).status).toBe(status)
    expect(f.state().user.emailVerifiedAt).toBeInstanceOf(Date)
  })
  it('preserves an existing verification timestamp', async () => {
    const f = fixture(); const earlier = new Date('2026-10-01T12:00:00Z'); f.state().user.emailVerifiedAt = earlier
    await verifyEmail(link, f.client)
    expect(f.state().user.emailVerifiedAt).toEqual(earlier)
  })
  it('rolls back the claim when the account is concurrently deleted', async () => {
    const f = fixture(); f.state().user.deletedAt = new Date()
    await expect(verifyEmail(link, f.client)).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    expect(f.state().token.consumedAt).toBeNull(); expect(mocks.email).not.toHaveBeenCalled()
  })
})
