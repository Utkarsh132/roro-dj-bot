import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Client = typeof import('../../integrations/dj-bot/src/api')
let api: Client
let surface: EventTarget
let fetcher: ReturnType<typeof vi.fn>
const session = { user: { id: 'disposable-dj-user', username: 'Disposable' },
  expires_at: '2026-11-11T00:00:00Z', csrf_token: null, access_token: null }

beforeEach(async () => {
  vi.resetModules()
  surface = Object.assign(new EventTarget(), { location: { origin: 'http://localhost:3000' } })
  vi.stubGlobal('window', surface)
  vi.stubGlobal('document', { cookie: 'roro_csrf=synthetic-csrf' })
  fetcher = vi.fn()
  vi.stubGlobal('fetch', fetcher)
  api = await import('../../integrations/dj-bot/src/api')
  fetcher.mockResolvedValueOnce(Response.json(session))
  await api.currentUser()
})
afterEach(() => { vi.unstubAllGlobals() })

describe('temporary website verification', () => {
  it.each([503, 429])('retains identity on a %s check and blocks private calls until fresh verification', async status => {
    const expired = vi.fn(), unavailable = vi.fn()
    surface.addEventListener(api.AUTH_EXPIRED_EVENT, expired)
    surface.addEventListener(api.AUTH_UNAVAILABLE_EVENT, unavailable)
    fetcher.mockResolvedValueOnce(Response.json({ detail: 'temporary' }, { status }))
    await expect(api.currentUser()).rejects.toBeInstanceOf(api.AuthenticationVerificationUnavailableError)
    await expect(api.listSessions()).rejects.toBeInstanceOf(api.AuthenticationVerificationUnavailableError)
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(expired).not.toHaveBeenCalled()
    expect(unavailable).toHaveBeenCalledOnce()
    fetcher.mockResolvedValueOnce(Response.json(session))
    expect((await api.currentUser())?.user.id).toBe(session.user.id)
    fetcher.mockResolvedValueOnce(Response.json({ sessions: [] }))
    expect(await api.listSessions()).toEqual([])
  })

  it('handles network failure as unavailable rather than ended access', async () => {
    const expired = vi.fn()
    surface.addEventListener(api.AUTH_EXPIRED_EVENT, expired)
    fetcher.mockRejectedValueOnce(new TypeError('synthetic network outage'))
    await expect(api.currentUser()).rejects.toBeInstanceOf(api.AuthenticationVerificationUnavailableError)
    expect(expired).not.toHaveBeenCalled()
    fetcher.mockResolvedValueOnce(Response.json(session))
    expect(await api.currentUser()).toMatchObject({ user: session.user })
  })

  it('does not mistake a typed streaming verification error for revocation', async () => {
    const expired = vi.fn()
    surface.addEventListener(api.AUTH_EXPIRED_EVENT, expired)
    fetcher.mockResolvedValueOnce(new Response('{"type":"error","code":"auth_unavailable","message":"retry"}\n',
      { headers: { 'content-type': 'application/x-ndjson' } }))
    await expect(api.streamChat('synthetic-session', 'general', 'test', vi.fn())).rejects.toBeInstanceOf(api.AuthenticationVerificationUnavailableError)
    expect(expired).not.toHaveBeenCalled()
    await expect(api.listSessions()).rejects.toBeInstanceOf(api.AuthenticationVerificationUnavailableError)
  })

  it('clears private credentials on definitive expiry and cookie account changes', async () => {
    fetcher.mockResolvedValueOnce(Response.json({ code: 'auth_required' }, { status: 401 }))
    expect(await api.currentUser()).toBeNull()
    await expect(api.listSessions()).rejects.toBeInstanceOf(api.AuthenticationError)
    fetcher.mockResolvedValueOnce(Response.json(session))
    await api.currentUser()
    vi.stubGlobal('document', { cookie: 'roro_csrf=different-account' })
    await expect(api.listSessions()).rejects.toBeInstanceOf(api.AuthenticationError)
    expect(fetcher).toHaveBeenCalledTimes(3)
  })
})
