import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ findUnique: vi.fn(), updateMany: vi.fn(), get: vi.fn(), delete: vi.fn() }))
vi.mock('./db', () => ({ db: { session: { findUnique: mocks.findUnique, updateMany: mocks.updateMany } } }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: mocks.get, delete: mocks.delete }), headers: async () => new Headers() }))
import { destroySession, getWebsiteSession } from './auth'

function session(patch: Record<string, unknown> = {}, userPatch: Record<string, unknown> = {}) {
  return {
    id: 'website-session-a', userId: 'website-user-a', revokedAt: null,
    expiresAt: new Date(Date.now() + 30_000),
    user: { id: 'website-user-a', email: 'synthetic@example.test', emailVerifiedAt: null,
      handle: 'synthetic', handleDisplay: 'Synthetic', displayName: 'Synthetic', role: 'ARTIST',
      staffRole: null, status: 'ACTIVE', deletedAt: null, ...userPatch },
    ...patch,
  }
}
beforeEach(() => { vi.clearAllMocks(); mocks.get.mockReturnValue({ value: 'synthetic-cookie' }); mocks.findUnique.mockResolvedValue(session()) })

describe('uncached website identity checks for DJ', () => {
  it('returns only the verified matching live website session and re-reads each time', async () => {
    mocks.findUnique.mockResolvedValue(session())
    expect(await getWebsiteSession('website-user-a', 'website-session-a')).toMatchObject({ user: { id: 'website-user-a' } })
    mocks.findUnique.mockResolvedValue(session({ revokedAt: new Date() }))
    expect(await getWebsiteSession('website-user-a', 'website-session-a')).toBeNull()
    expect(mocks.findUnique).toHaveBeenCalledTimes(2)
  })

  it.each([
    { userId: 'website-user-b' }, { revokedAt: new Date() }, { expiresAt: new Date(0) },
  ])('rejects mismatched, revoked or expired sessions %j', async patch => {
    mocks.findUnique.mockResolvedValue(session(patch))
    expect(await getWebsiteSession('website-user-a', 'website-session-a')).toBeNull()
  })

  it.each([{ deletedAt: new Date() }, { status: 'SUSPENDED' }, { status: 'DEACTIVATED' }])('rejects restricted accounts %j', async patch => {
    mocks.findUnique.mockResolvedValue(session({}, patch))
    expect(await getWebsiteSession('website-user-a', 'website-session-a')).toBeNull()
  })

  it('does not convert database outages into valid authentication', async () => {
    mocks.findUnique.mockRejectedValue(new Error('synthetic outage'))
    await expect(getWebsiteSession('website-user-a', 'website-session-a')).rejects.toThrow('synthetic outage')
  })
})

describe('website logout revocation', () => {
  it('revokes the database session before clearing both browser cookies', async () => {
    mocks.updateMany.mockResolvedValue({ count: 1 })
    await destroySession()
    expect(mocks.updateMany).toHaveBeenCalledOnce()
    expect(mocks.updateMany.mock.invocationCallOrder[0]).toBeLessThan(mocks.delete.mock.invocationCallOrder[0])
    expect(mocks.delete.mock.calls.map(([name]) => name)).toEqual(['roro_session', 'roro_csrf'])
  })

  it('reports a safe failure and retains browser state when DB revocation fails', async () => {
    mocks.updateMany.mockRejectedValue(new Error('private database details'))
    await expect(destroySession()).rejects.toMatchObject({ status: 500, message: 'Sign-out could not be confirmed. Please try again.' })
    expect(mocks.delete).not.toHaveBeenCalled()
  })
})
