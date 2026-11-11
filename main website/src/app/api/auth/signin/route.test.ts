import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { rateLimited } from '@/lib/errors'

const mocks = vi.hoisted(() => ({
  csrf: vi.fn(), rate: vi.fn(), findUser: vi.fn(), updateUser: vi.fn(),
  verify: vi.fn(), issue: vi.fn(), publishCookies: vi.fn(),
}))
vi.mock('@/lib/auth', () => ({
  assertCsrf: mocks.csrf, requireUser: vi.fn(), destroySession: vi.fn(),
  issueSession: mocks.issue, setSessionCookies: mocks.publishCookies,
}))
vi.mock('@/lib/rate-limit-identity', () => ({ rateLimitVisitorKey: async () => 'a:synthetic-visitor' }))
vi.mock('@/lib/rate-limit', () => ({
  enforceRateLimit: mocks.rate,
  rateLimitHeaders: (result: { remaining: number }) => ({ 'X-RateLimit-Remaining': String(result.remaining) }),
}))
vi.mock('@/lib/db', () => ({ db: { user: { findUnique: mocks.findUser, updateMany: mocks.updateUser } } }))
vi.mock('@/lib/crypto', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/crypto')>(),
  verifyPassword: mocks.verify, hashPassword: async () => 'synthetic-dummy-hash',
}))
vi.mock('@/server/services/email-service', () => ({ sendTemplatedEmail: vi.fn() }))
vi.mock('@/server/services/search-service', () => ({ indexEntity: vi.fn() }))
vi.mock('@/lib/badges', () => ({ syncBadges: vi.fn() }))

import { POST } from './route'
import { signIn } from '@/server/services/auth-service'

const identity = { id: 'fixture-owner-a', email: 'fixture@beta-test.invalid',
  handle: 'fixture-a', handleDisplay: 'fixture-a', displayName: 'Synthetic fixture',
  emailVerifiedAt: new Date('2026-01-01T00:00:00Z'), role: 'BOTH', staffRole: null,
  status: 'ACTIVE', deletedAt: null, passwordHash: 'synthetic-password-hash' }
const context = { params: Promise.resolve({}) }
const credentials = { email: identity.email, password: 'Synthetic-password-123' }
function request(body: unknown) {
  return new NextRequest('http://localhost:3000/api/auth/signin', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
}
beforeEach(() => {
  vi.clearAllMocks()
  mocks.csrf.mockResolvedValue(undefined)
  mocks.rate.mockResolvedValue({ allowed: true, remaining: 9 })
  mocks.findUser.mockResolvedValue(identity); mocks.updateUser.mockResolvedValue({ count: 1 })
  mocks.verify.mockResolvedValue(true)
  mocks.issue.mockResolvedValue({ sessionId: 'fixture-session', token: 'fixture-secret', csrfSecret: 'fixture-csrf' })
  mocks.publishCookies.mockResolvedValue(undefined)
})

describe('sign-in visitor and email rate budgets', () => {
  it('charges one visitor unit and one separate email unit through the actual route and service', async () => {
    const response = await POST(request(credentials), context)
    expect(response.status).toBe(200)
    expect(mocks.rate.mock.calls).toEqual([
      ['auth:login', 'a:synthetic-visitor', undefined],
      ['auth:login', identity.email],
    ])
    expect(mocks.publishCookies).toHaveBeenCalledTimes(1)
    expect(response.headers.get('x-ratelimit-remaining')).toBe('9')
    const body = await response.json()
    expect(body.user.id).toBe(identity.id)
    expect(body).not.toHaveProperty('token')
    expect(JSON.stringify(body)).not.toContain(credentials.password)
  })

  it('still charges the visitor before rejecting malformed credentials without email or password work', async () => {
    const response = await POST(request({ email: 'invalid', password: credentials.password }), context)
    expect(response.status).toBe(422)
    expect(mocks.rate.mock.calls).toEqual([['auth:login', 'a:synthetic-visitor', undefined]])
    expect(mocks.findUser).not.toHaveBeenCalled()
    expect(mocks.verify).not.toHaveBeenCalled()
    expect(mocks.issue).not.toHaveBeenCalled()
  })

  it('denies an exhausted visitor before parsing even an invalid body', async () => {
    mocks.rate.mockRejectedValue(rateLimited(42))
    const response = await POST(request({ email: 'invalid' }), context)
    expect(response.status).toBe(429)
    expect(response.headers.get('retry-after')).toBe('42')
    expect(mocks.rate).toHaveBeenCalledTimes(1)
    expect(mocks.findUser).not.toHaveBeenCalled()
    expect(mocks.issue).not.toHaveBeenCalled()
  })

  it('retains both independent checks for a direct service caller with its own visitor key', async () => {
    const result = await signIn({ ...credentials, clientKey: 'direct-visitor' })
    expect(result.user.id).toBe(identity.id)
    expect(mocks.rate.mock.calls).toEqual([
      ['auth:login', identity.email], ['auth:login', 'direct-visitor'],
    ])
  })

  it('direct service callers cannot skip a failed visitor check to verify passwords or create sessions', async () => {
    mocks.rate.mockImplementation(async (_name, key) => {
      if (key === 'direct-visitor') throw rateLimited(42)
      return { allowed: true, remaining: 9 }
    })
    await expect(signIn({ ...credentials, clientKey: 'direct-visitor' })).rejects.toMatchObject({ code: 'RATE_LIMITED' })
    expect(mocks.findUser).not.toHaveBeenCalled()
    expect(mocks.verify).not.toHaveBeenCalled()
    expect(mocks.issue).not.toHaveBeenCalled()
  })

  it('a failed credential attempt also consumes only one visitor unit', async () => {
    mocks.verify.mockResolvedValue(false)
    expect((await POST(request(credentials), context)).status).toBe(401)
    expect(mocks.rate.mock.calls).toEqual([
      ['auth:login', 'a:synthetic-visitor', undefined], ['auth:login', identity.email],
    ])
    expect(mocks.issue).not.toHaveBeenCalled()
    expect(mocks.publishCookies).not.toHaveBeenCalled()
  })
})
