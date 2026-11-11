import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DbClient } from '@/lib/db'
import type { SessionUser } from '@/lib/auth'
import { sha256Base64Url } from '@/lib/crypto'

const mocks = vi.hoisted(() => ({ verify: vi.fn(), cookies: vi.fn(), issue: vi.fn(), revoke: vi.fn() }))
vi.mock('@/lib/auth', () => ({ issueSession: mocks.issue, setSessionCookies: mocks.cookies, destroySession: vi.fn(), requestFingerprint: vi.fn() }))
vi.mock('@/lib/crypto', async original => ({ ...await original<typeof import('@/lib/crypto')>(),
  verifyPassword: mocks.verify, hashPassword: async (value: string) => `hash:${value}`,
}))
vi.mock('@/lib/rate-limit', () => ({ enforceRateLimit: vi.fn() }))
vi.mock('@/lib/session-revocation', () => ({ announceSessionRevocation: mocks.revoke }))
vi.mock('./email-service', () => ({ sendTemplatedEmail: vi.fn() }))
vi.mock('./search-service', () => ({ indexEntity: vi.fn() }))
vi.mock('@/lib/badges', () => ({ syncBadges: vi.fn() }))
import { changePassword, resetPassword, signIn } from './auth-service'

const resetToken = 'synthetic-race-reset-token-not-a-real-credential'
function deferred() { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve }); return { promise, release } }
function fixture() {
  type State = { user: Record<string, unknown>; sessions: Array<{ id: string; revokedAt: Date | null }>; consumedAt: Date | null }
  let state: State = {
    user: { id: 'synthetic-user', emailNormalized: 'synthetic@test.invalid', email: 'synthetic@test.invalid', passwordHash: 'hash:old-password-123', status: 'ACTIVE', deletedAt: null, handle: 'synthetic', handleDisplay: 'Synthetic', displayName: 'Synthetic', role: 'ARTIST', staffRole: null },
    sessions: [{ id: 'existing-session', revokedAt: null }], consumedAt: null,
  }
  let lock = Promise.resolve()
  const writes: string[] = []
  const make = () => ({
    user: {
      findUnique: async () => ({ ...state.user }),
      updateMany: async ({ where, data }: { where: { passwordHash: string; status: { notIn: string[] } }; data: Record<string, unknown> }) => {
        if (state.user.passwordHash !== where.passwordHash || state.user.deletedAt || where.status.notIn.includes(state.user.status as string)) return { count: 0 }
        writes.push('credential-cas'); state.user = { ...state.user, ...data }; return { count: 1 }
      },
      update: async ({ data }: { data: Record<string, unknown> }) => { writes.push('password-reset'); state.user = { ...state.user, ...data }; return state.user },
    },
    session: {
      create: async () => { const session = { id: 'new-session', revokedAt: null }; state.sessions.push(session); writes.push('session-created'); return session },
      findFirst: async ({ where }: { where: { id: string } }) => state.sessions.find(s => s.id === where.id && !s.revokedAt) ?? null,
      updateMany: async ({ where, data }: { where: { id?: { not: string } }; data: { revokedAt: Date } }) => {
        let count = 0; for (const s of state.sessions) if (!s.revokedAt && s.id !== where.id?.not) { s.revokedAt = data.revokedAt; count++ }
        writes.push('sessions-revoked'); return { count }
      },
    },
    emailToken: {
      findUnique: async ({ where }: { where: { id?: string; tokenHash?: string } }) => where.id || where.tokenHash === sha256Base64Url(resetToken)
        ? { id: 'reset-token', userId: 'synthetic-user', purpose: 'PASSWORD_RESET', newEmail: null, consumedAt: state.consumedAt, expiresAt: new Date(Date.now() + 60_000) } : null,
      updateMany: async () => { if (state.consumedAt) return { count: 0 }; state.consumedAt = new Date(); return { count: 1 } },
    },
  })
  const client = { ...make(), $transaction: async <T>(action: (tx: DbClient) => Promise<T>) => {
    const previous = lock; const next = deferred(); lock = next.promise; await previous
    const before = structuredClone(state)
    try { return await action(make() as unknown as DbClient) } catch (error) { state = before; throw error } finally { next.release() }
  } }
  mocks.issue.mockImplementation(async (_user: string, tx: DbClient) => {
    const row = await tx.session.create({ data: {} } as never)
    return { sessionId: row.id, token: 'synthetic', csrfSecret: 'synthetic' }
  })
  return { client: client as unknown as DbClient, state: () => state, writes, actor: { id: 'synthetic-user' } as SessionUser }
}
beforeEach(() => { vi.clearAllMocks(); mocks.verify.mockImplementation(async (_password, hash) => hash === 'hash:old-password-123'); mocks.cookies.mockResolvedValue(undefined) })

describe('credential version races with committed password reset', () => {
  it('refuses login verified before a reset that commits before session creation', async () => {
    const f = fixture(); const reached = deferred(); const resume = deferred()
    mocks.verify.mockImplementationOnce(async () => { reached.release(); await resume.promise; return true })
    const login = signIn({ email: 'synthetic@test.invalid', password: 'old-password-123' }, f.client)
    const rejected = expect(login).rejects.toMatchObject({ code: 'UNAUTHENTICATED' })
    await reached.promise; await resetPassword({ token: resetToken, newPassword: 'reset-password-456' }, f.client); resume.release(); await rejected
    expect(f.state().user.passwordHash).toBe('hash:reset-password-456')
    expect(f.state().sessions).toHaveLength(1); expect(f.state().sessions[0].revokedAt).toBeInstanceOf(Date)
    expect(mocks.issue).not.toHaveBeenCalled(); expect(mocks.cookies).not.toHaveBeenCalled()
  })
  it('revokes a newly issued session when login locks first and reset must wait', async () => {
    const f = fixture(); const reached = deferred(); const resume = deferred(); const issue = mocks.issue.getMockImplementation()!
    mocks.issue.mockImplementationOnce(async (...args) => { const row = await issue(...args); reached.release(); await resume.promise; return row })
    const login = signIn({ email: 'synthetic@test.invalid', password: 'old-password-123' }, f.client)
    await reached.promise
    let resetFinished = false
    const reset = resetPassword({ token: resetToken, newPassword: 'reset-password-456' }, f.client).then(() => { resetFinished = true })
    await new Promise(resolve => setImmediate(resolve)); expect(resetFinished).toBe(false)
    expect(mocks.cookies).not.toHaveBeenCalled(); resume.release(); await login; await reset
    expect(f.writes).toEqual(['credential-cas', 'session-created', 'password-reset', 'sessions-revoked'])
    expect(f.state().sessions.every(s => s.revokedAt instanceof Date)).toBe(true)
    expect(mocks.cookies).toHaveBeenCalledOnce()
  })
  it('refuses password change verified before reset instead of overwriting the newer credential', async () => {
    const f = fixture(); const reached = deferred(); const resume = deferred()
    mocks.verify.mockImplementationOnce(async () => { reached.release(); await resume.promise; return true })
    const change = changePassword(f.actor, { currentPassword: 'old-password-123', newPassword: 'changed-password-789', keepSessionId: 'existing-session' }, f.client)
    const rejected = expect(change).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await reached.promise; await resetPassword({ token: resetToken, newPassword: 'reset-password-456' }, f.client); resume.release(); await rejected
    expect(f.state().user.passwordHash).toBe('hash:reset-password-456')
    expect(f.state().sessions.every(s => s.revokedAt instanceof Date)).toBe(true)
  })
  it('rolls back password changes when the nominated current session is already revoked', async () => {
    const f = fixture(); f.state().sessions[0].revokedAt = new Date()
    await expect(changePassword(f.actor, { currentPassword: 'old-password-123', newPassword: 'changed-password-789', keepSessionId: 'existing-session' }, f.client)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' })
    expect(f.state().user.passwordHash).toBe('hash:old-password-123')
  })
  it('does not publish cookies or revocation hints for a rolled-back session write', async () => {
    const f = fixture(); mocks.issue.mockRejectedValueOnce(new Error('synthetic insert failure'))
    await expect(signIn({ email: 'synthetic@test.invalid', password: 'old-password-123' }, f.client)).rejects.toThrow('synthetic insert failure')
    expect(f.state().sessions).toHaveLength(1); expect(mocks.cookies).not.toHaveBeenCalled(); expect(mocks.revoke).not.toHaveBeenCalled()
  })
  it('publishes revocation only after the complete password reset commits', async () => {
    const f = fixture(); mocks.revoke.mockImplementation(() => {
      expect(f.state().user.passwordHash).toBe('hash:reset-password-456')
      expect(f.state().consumedAt).toBeInstanceOf(Date)
      expect(f.state().sessions.every(s => s.revokedAt instanceof Date)).toBe(true)
    })
    await resetPassword({ token: resetToken, newPassword: 'reset-password-456' }, f.client)
    expect(mocks.revoke).toHaveBeenCalledExactlyOnceWith({ userId: 'synthetic-user', exceptSessionId: undefined })
  })
})
