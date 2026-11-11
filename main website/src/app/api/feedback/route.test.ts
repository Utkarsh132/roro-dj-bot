import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { forbidden, rateLimited, unauthenticated } from '@/lib/errors'
import { __resetEnvForTests } from '@/lib/env'

const mocks = vi.hoisted(() => ({
  csrf: vi.fn(), currentUser: vi.fn(), requireUser: vi.fn(), rate: vi.fn(),
  submit: vi.fn(), list: vi.fn(), setStatus: vi.fn(),
}))
vi.mock('@/lib/auth', () => ({
  assertCsrf: mocks.csrf, getCurrentUser: mocks.currentUser, requireUser: mocks.requireUser,
}))
vi.mock('@/lib/rate-limit-identity', () => ({ rateLimitVisitorKey: async () => 'a:synthetic-visitor' }))
vi.mock('@/lib/rate-limit', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/rate-limit')>(), enforceRateLimit: mocks.rate,
}))
vi.mock('@/lib/db', async () => ({ db: {}, Prisma: (await import('@/generated/prisma')).Prisma }))
vi.mock('@/server/services/feedback-service', async importOriginal => ({
  ...await importOriginal<typeof import('@/server/services/feedback-service')>(),
  submitFeedback: mocks.submit, listFeedback: mocks.list, setFeedbackStatus: mocks.setStatus,
}))

import { GET, POST } from './route'
import { PATCH } from './[id]/route'

const origin = 'http://localhost:3000'
const actor = { id: 'fixture-owner-a', handle: 'fixture-a', staffRole: null }
const reviewer = { id: 'fixture-reviewer', handle: 'fixture-reviewer', staffRole: null }
const input = { submissionKey: '00000000-0000-4000-8000-000000000001', category: 'BUG',
  title: 'Synthetic feedback', description: 'Synthetic reproduction details for this test.', pagePath: '/lyrics' }
const disallowedHeaders: Array<Record<string, string>> = [
  { Origin: '' }, { Origin: 'https://unrelated.invalid' },
  { Origin: origin + '/' }, { Origin: origin, 'sec-fetch-site': 'cross-site' },
]
const context = { params: Promise.resolve({}) }
const itemContext = { params: Promise.resolve({ id: 'fixture-feedback' }) }
function request(body: unknown, options: { method?: string; headers?: Record<string, string>; path?: string } = {}) {
  return new NextRequest(origin + (options.path ?? '/api/feedback'), {
    method: options.method ?? 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', ...options.headers },
    body: JSON.stringify(body),
  })
}
beforeEach(() => {
  vi.clearAllMocks()
  __resetEnvForTests({ NODE_ENV:'test', APP_ENV:'demo', APP_URL:origin })
  mocks.csrf.mockResolvedValue(undefined); mocks.currentUser.mockResolvedValue(null)
  mocks.requireUser.mockResolvedValue(reviewer)
  mocks.rate.mockResolvedValue({ allowed: true, limit: 5, remaining: 4,
    resetAt: new Date('2099-01-01T00:00:00Z'), retryAfterSeconds: 3600 })
  mocks.submit.mockResolvedValue({ id: 'fixture-feedback', accepted: true })
  mocks.list.mockResolvedValue({ feedback: [], nextCursor: null })
  mocks.setStatus.mockResolvedValue({ updated: true })
})

describe('public feedback submission boundary', () => {
  it('accepts configured public HTTPS origin behind an internal HTTP listener, ignoring spoofed forwarding headers', async () => {
    __resetEnvForTests({ NODE_ENV:'test', APP_ENV:'staging', APP_URL:'https://beta.roro.test' })
    expect((await POST(request(input,{ headers:{ Host:'beta.roro.test',Origin:'https://beta.roro.test','x-forwarded-host':'unrelated.invalid' } }),context)).status).toBe(201)
    expect((await POST(request(input,{ headers:{ Origin:origin,'x-forwarded-host':'localhost:3000' } }),context)).status).toBe(403)
  })
  it('accepts the second loopback name only in an explicit local preview', async () => {
    expect((await POST(request(input,{ headers:{ Host:'127.0.0.1:3000',Origin:'http://127.0.0.1:3000' } }),context)).status).toBe(201)
    __resetEnvForTests({ NODE_ENV:'test', APP_ENV:'staging', APP_URL:origin })
    expect((await POST(request(input,{ headers:{ Host:'127.0.0.1:3000',Origin:'http://127.0.0.1:3000' } }),context)).status).toBe(403)
  })
  it('accepts a same-origin guest through the mutation wrapper and passes no invented identity', async () => {
    const response = await POST(request(input), context)
    expect(response.status).toBe(201)
    expect(await response.json()).toEqual({ feedback: { id: 'fixture-feedback', accepted: true } })
    expect(mocks.csrf).toHaveBeenCalledTimes(1)
    expect(mocks.submit).toHaveBeenCalledWith(null, input)
    expect(mocks.rate.mock.calls).toEqual([['feedback:create', 'a:synthetic-visitor', undefined]])
    expect(response.headers.get('ratelimit-remaining')).toBe('4')
  })

  it('accepts the browser form payload with every optional text field blank', async () => {
    const browserPayload = { ...input, pagePath: '', steps: '', expected: '', device: '', website: '' }
    const response = await POST(request(browserPayload), context)
    expect(response.status).toBe(201)
    expect(mocks.submit).toHaveBeenCalledWith(null, browserPayload)
    expect(await response.json()).toEqual({ feedback: { id: 'fixture-feedback', accepted: true } })
  })

  it.each(disallowedHeaders)('requires an exact request Origin and rejects cross-site metadata: %j', async headers => {
    const response = await POST(request(input, { headers }), context)
    expect(response.status).toBe(403)
    expect(mocks.currentUser).not.toHaveBeenCalled()
    expect(mocks.rate).not.toHaveBeenCalled()
    expect(mocks.submit).not.toHaveBeenCalled()
  })

  it('CSRF denial occurs before any identity lookup, rate consumption or write', async () => {
    mocks.csrf.mockRejectedValue(forbidden('Synthetic CSRF denial'))
    expect((await POST(request(input), context)).status).toBe(403)
    expect(mocks.currentUser).not.toHaveBeenCalled()
    expect(mocks.rate).not.toHaveBeenCalled()
    expect(mocks.submit).not.toHaveBeenCalled()
  })

  it.each(['submitterUserId', 'userId', 'reviewerId', 'status', 'staffRole'])('rejects supplied %s before service writes', async field => {
    expect((await POST(request({ ...input, [field]: field === 'status' ? 'DONE' : 'foreign-user' }), context)).status).toBe(422)
    expect(mocks.submit).not.toHaveBeenCalled()
  })

  it('rejects an oversized declared body before reading its stream', async () => {
    const req = request(input, { headers: { 'Content-Length': String(64 * 1024 + 1) } })
    const response = await POST(req, context)
    expect(response.status).toBe(413)
    expect(req.bodyUsed).toBe(false)
    expect(mocks.submit).not.toHaveBeenCalled()
  })

  it('enforces the wire limit even without a content-length header', async () => {
    const response = await POST(request({ ...input, description: 'x'.repeat(64 * 1024) }), context)
    expect(response.status).toBe(413)
    expect(mocks.submit).not.toHaveBeenCalled()
  })

  it('also applies the tighter feedback field bound within the allowed wire size', async () => {
    expect((await POST(request({ ...input, description: 'x'.repeat(4001) }), context)).status).toBe(422)
    expect(mocks.submit).not.toHaveBeenCalled()
  })

  it('returns actionable 429 headers and never writes after an exhausted visitor budget', async () => {
    mocks.rate.mockRejectedValue(rateLimited(42))
    const response = await POST(request(input), context)
    expect(response.status).toBe(429)
    expect(response.headers.get('retry-after')).toBe('42')
    expect(response.headers.get('ratelimit-remaining')).toBe('0')
    expect((await response.json()).error.code).toBe('RATE_LIMITED')
    expect(mocks.submit).not.toHaveBeenCalled()
  })

  it('passes only the server-authenticated user and separately limits the account', async () => {
    mocks.currentUser.mockResolvedValue(actor)
    expect((await POST(request(input), context)).status).toBe(201)
    expect(mocks.submit).toHaveBeenCalledWith(actor, input)
    expect(mocks.rate.mock.calls).toEqual([
      ['feedback:create', 'a:synthetic-visitor', undefined],
      ['feedback:create', 'account:' + actor.id, undefined],
    ])
  })
})

describe('private feedback review routes', () => {
  it('requires authentication before requesting feedback from its service', async () => {
    mocks.requireUser.mockRejectedValue(unauthenticated())
    const response = await GET(new NextRequest(origin + '/api/feedback'), context)
    expect(response.status).toBe(401)
    expect(mocks.list).not.toHaveBeenCalled()
  })

  it('retains the reviewer service denial and reveals no private list', async () => {
    mocks.requireUser.mockResolvedValue(actor)
    mocks.list.mockRejectedValue(forbidden('Feedback is private to reviewers'))
    const response = await GET(new NextRequest(origin + '/api/feedback'), context)
    expect(response.status).toBe(403)
    expect(mocks.list).toHaveBeenCalledWith(actor, {})
    expect(await response.json()).not.toHaveProperty('feedback')
  })

  it('passes strict filters to the authenticated reviewer and prevents response caching', async () => {
    const response = await GET(new NextRequest(origin + '/api/feedback?status=OPEN&category=BUG'), context)
    expect(response.status).toBe(200)
    expect(mocks.list).toHaveBeenCalledWith(reviewer, { status: 'OPEN', category: 'BUG' })
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await response.json()).toEqual({ feedback: [], nextCursor: null })
  })

  it('rejects caller-supplied review identity in query parameters', async () => {
    expect((await GET(new NextRequest(origin + '/api/feedback?reviewerId=foreign-user'), context)).status).toBe(422)
    expect(mocks.list).not.toHaveBeenCalled()
  })

  it('protects PATCH with CSRF before changing status', async () => {
    mocks.csrf.mockRejectedValue(forbidden('Synthetic CSRF denial'))
    expect((await PATCH(request({ status: 'PLANNED' }, { method: 'PATCH' }), itemContext)).status).toBe(403)
    expect(mocks.requireUser).not.toHaveBeenCalled()
    expect(mocks.setStatus).not.toHaveBeenCalled()
  })

  it('denies unauthenticated PATCH before calling the status service', async () => {
    mocks.requireUser.mockRejectedValue(unauthenticated())
    expect((await PATCH(request({ status: 'DONE' }, { method: 'PATCH' }), itemContext)).status).toBe(401)
    expect(mocks.setStatus).not.toHaveBeenCalled()
  })

  it('preserves private403 for authenticated users without reviewer permission', async () => {
    mocks.requireUser.mockResolvedValue(actor)
    mocks.setStatus.mockRejectedValue(forbidden('Feedback is private to reviewers'))
    const response = await PATCH(request({ status: 'DONE' }, { method: 'PATCH' }), itemContext)
    expect(response.status).toBe(403)
    expect(mocks.setStatus).toHaveBeenCalledWith(actor, 'fixture-feedback', 'DONE')
    expect(await response.json()).not.toHaveProperty('updated')
  })

  it('passes only the server reviewer and validated route ID/status, with no-store success', async () => {
    const response = await PATCH(request({ status: 'IN_REVIEW' }, { method: 'PATCH' }), itemContext)
    expect(response.status).toBe(200)
    expect(mocks.setStatus).toHaveBeenCalledWith(reviewer, 'fixture-feedback', 'IN_REVIEW')
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await response.json()).toEqual({ updated: true })
  })

  it.each([{ status: 'PUBLISHED' }, { status: 'DONE', userId: 'foreign-user' }, { status: 'DONE', reviewerId: 'foreign-user' }])('rejects unapproved PATCH fields and status: %j', async body => {
    expect((await PATCH(request(body, { method: 'PATCH' }), itemContext)).status).toBe(422)
    expect(mocks.setStatus).not.toHaveBeenCalled()
  })
})
