import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { forbidden, unauthenticated } from '@/lib/errors'

const mocks = vi.hoisted(() => ({ csrf: vi.fn(), requireUser: vi.fn(), getAuth: vi.fn(), saveProfile: vi.fn(), savePreferences: vi.fn(), deactivate: vi.fn(), password: vi.fn(), cookieDelete: vi.fn() }))
vi.mock('@/lib/auth', () => ({ assertCsrf: mocks.csrf, requireUser: mocks.requireUser, getAuth: mocks.getAuth, SESSION_COOKIE: 'roro_session', CSRF_COOKIE: 'roro_csrf' }))
vi.mock('next/headers', () => ({ cookies: async () => ({ delete: mocks.cookieDelete }) }))
vi.mock('@/lib/rate-limit', () => ({ enforceRateLimit: async () => ({ allowed: true, remaining: 4 }), rateLimitHeaders: () => ({}) }))
vi.mock('@/server/services/account-settings-service', () => ({ saveProfileSettings: mocks.saveProfile, saveNotificationSettings: mocks.savePreferences, deactivateOwnAccount: mocks.deactivate }))
vi.mock('@/server/services/auth-service', () => ({ changePassword: mocks.password }))
vi.mock('@/server/services/notification-service', () => ({ getPreferences: async () => [] }))
import { PATCH as profile } from './profile/route'
import { POST as password } from './password/route'
import { POST as deactivate } from './deactivate/route'
import { PATCH as preferences } from '../notifications/preferences/route'

const actor = { id: 'owner-a', handle: 'synthetic-a' }
const context = { params: Promise.resolve({}) }
function request(body: unknown, method = 'POST') { return new NextRequest('http://localhost:3000/api/account', { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) }
beforeEach(() => {
  vi.clearAllMocks()
  mocks.csrf.mockResolvedValue(undefined); mocks.requireUser.mockResolvedValue(actor); mocks.getAuth.mockResolvedValue({ user: actor, sessionId: 'website-session-a' })
  mocks.saveProfile.mockResolvedValue(undefined); mocks.savePreferences.mockResolvedValue(undefined); mocks.deactivate.mockResolvedValue(undefined); mocks.password.mockResolvedValue({ revokedSessions: 2 })
})

describe('existing website auth protects account forms', () => {
  it('rejects CSRF before any profile mutation', async () => {
    mocks.csrf.mockRejectedValue(forbidden('Synthetic CSRF rejection'))
    expect((await profile(request({ displayName: 'Test Artist' }, 'PATCH'), context)).status).toBe(403)
    expect(mocks.saveProfile).not.toHaveBeenCalled()
  })
  it('denies guest profile/preferences and password changes', async () => {
    mocks.requireUser.mockRejectedValue(unauthenticated()); mocks.getAuth.mockResolvedValue(null)
    expect((await profile(request({ displayName: 'Test Artist' }, 'PATCH'), context)).status).toBe(401)
    expect((await preferences(request({ preferences: [{ group: 'SOCIAL', inApp: true, email: false }] }, 'PATCH'), context)).status).toBe(401)
    expect((await password(request({ currentPassword: 'old-password', newPassword: 'new-password-123', confirmPassword: 'new-password-123' }), context)).status).toBe(401)
    expect(mocks.password).not.toHaveBeenCalled()
  })
  it('prevents submitted foreign identity from changing the selected owner', async () => {
    const rejected = await profile(request({ displayName: 'Test Artist', userId: 'foreign-b' }, 'PATCH'), context)
    expect(rejected.status).toBe(422)
    expect(mocks.saveProfile).not.toHaveBeenCalled()
    expect((await profile(request({ displayName: 'Test Artist', bio: 'Synthetic bio' }, 'PATCH'), context)).status).toBe(200)
    expect(mocks.saveProfile).toHaveBeenCalledWith(actor, { displayName: 'Test Artist', bio: 'Synthetic bio' })
  })
  it('passes only the verified current session to password change', async () => {
    const result = await password(request({ currentPassword: 'old-password', newPassword: 'new-password-123', confirmPassword: 'new-password-123' }), context)
    expect(await result.json()).toEqual({ updated: true, revokedSessions: 2 })
    expect(mocks.password).toHaveBeenCalledWith(actor, { currentPassword: 'old-password', newPassword: 'new-password-123', keepSessionId: 'website-session-a' })
    expect((await password(request({ currentPassword: 'old-password', newPassword: 'new-password-123', confirmPassword: 'new-password-123', keepSessionId: 'foreign-session' }), context)).status).toBe(422)
  })
  it('retains browser cookies when deactivation/revocation cannot commit', async () => {
    mocks.deactivate.mockRejectedValue(new Error('synthetic isolated failure'))
    const result = await deactivate(request({ currentPassword: 'correct-password', confirmed: true }), context)
    expect(result.status).toBe(500)
    expect(mocks.cookieDelete).not.toHaveBeenCalled()
    expect(JSON.stringify(await result.json())).not.toContain('synthetic isolated failure')
  })
  it('clears cookies only after confirmed deactivation and rejects missing confirmation', async () => {
    expect((await deactivate(request({ currentPassword: 'correct-password', confirmed: false }), context)).status).toBe(422)
    expect(mocks.deactivate).not.toHaveBeenCalled()
    expect((await deactivate(request({ currentPassword: 'correct-password', confirmed: true }), context)).status).toBe(204)
    expect(mocks.cookieDelete.mock.calls).toEqual([['roro_session'], ['roro_csrf']])
  })
})
