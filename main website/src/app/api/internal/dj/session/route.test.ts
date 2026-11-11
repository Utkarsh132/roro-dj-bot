import { createHmac } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetEnvForTests } from '@/lib/env'

const mocks = vi.hoisted(() => ({ getWebsiteSession: vi.fn() }))
vi.mock('@/lib/auth', () => ({ getWebsiteSession: mocks.getWebsiteSession }))
vi.mock('@/lib/dj-copilot-access', () => ({ readCopilotPolicy: vi.fn(async () => ({ enabled: true, beta_required: false, approved: true })) }))
import { POST } from './route'

const key = 'synthetic-bridge-key-at-least-thirty-two-characters'
function request(patch: Record<string, unknown> = {}, url = 'http://127.0.0.1:3000/api/internal/dj/session') {
  const now = Math.floor(Date.now() / 1000)
  const claims = { v: 1, iss: 'dj-api', aud: 'roro-website', sub: 'website-user-a', sid: 'website-session-a', iat: now, exp: now + 30, nonce: '0123456789abcdef', ...patch }
  const encoded = Buffer.from(JSON.stringify(claims)).toString('base64url')
  return new Request(url, { method: 'POST', headers: {
    'x-roro-bridge-assertion': encoded, 'x-roro-bridge-signature': createHmac('sha256', key).update(encoded).digest('hex'),
  } })
}
beforeEach(() => {
  vi.clearAllMocks()
  __resetEnvForTests({ NODE_ENV: 'test', RORO_DJ_BRIDGE_SECRET: key })
})

describe('local DJ website-session introspection', () => {
  it('returns minimum live identity data with no-store, without credential hashes or email', async () => {
    mocks.getWebsiteSession.mockResolvedValue({ user: { id: 'website-user-a', handle: 'synthetic', handleDisplay: 'Synthetic' }, expiresAt: new Date('2026-11-01T00:00:00Z') })
    const response = await POST(request())
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ active: true, sub: 'website-user-a', sid: 'website-session-a', handle: 'Synthetic', expires_at: '2026-11-01T00:00:00.000Z', copilot: { enabled: true, beta_required: false, approved: true } })
    expect(mocks.getWebsiteSession).toHaveBeenCalledWith('website-user-a', 'website-session-a')
  })

  it('returns inactive for absent or no-longer-authorised sessions', async () => {
    mocks.getWebsiteSession.mockResolvedValue(null)
    expect(await (await POST(request())).json()).toEqual({ active: false })
  })

  it('rejects browser cookies, forward-direction assertions, stale signatures and public hosting before lookup', async () => {
    expect((await POST(new Request('http://localhost:3000/api/internal/dj/session', { method: 'POST', headers: { cookie: 'roro_session=synthetic' } }))).status).toBe(401)
    expect((await POST(request({ iss: 'roro-website', aud: 'dj-api' }))).status).toBe(401)
    expect((await POST(request({ exp: 1 }))).status).toBe(401)
    expect((await POST(request({}, 'https://public.example/api/internal/dj/session'))).status).toBe(403)
    expect(mocks.getWebsiteSession).not.toHaveBeenCalled()
  })

  it('fails closed on configuration or database failure', async () => {
    mocks.getWebsiteSession.mockRejectedValue(new Error('private database details'))
    const response = await POST(request())
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ active: false })
    __resetEnvForTests({ NODE_ENV: 'test' })
    expect((await POST(request())).status).toBe(503)
  })
})
