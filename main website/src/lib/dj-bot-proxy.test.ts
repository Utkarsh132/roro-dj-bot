import { createHmac } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { relayDjRequest, type DJWebsiteAccess } from './dj-bot-proxy'
import { bodyDigest } from './dj-bot-trust'
import { forbidden } from './errors'

const base = 'http://localhost:3000/api/dj-bot/'
const secret = 'synthetic-bridge-key-at-least-thirty-two-characters'
const identity = { userId: 'website-user-a', sessionId: 'website-session-a' }
function request(path: string, init: RequestInit = {}) { return new Request(base + path, init) }
function access(overrides: Partial<DJWebsiteAccess> = {}): DJWebsiteAccess {
  return {
    authenticate: vi.fn(async () => identity), assertCsrf: vi.fn(async () => {}),
    isActive: vi.fn(async () => true), secret: () => secret, ...overrides,
  }
}
function relay(req: Request, path: string[], upstream: typeof fetch, auth = access()) {
  return relayDjRequest(req, path, upstream, auth)
}
afterEach(() => vi.useRealTimers())

describe('website-authenticated local DJ bridge', () => {
  it('exposes numeric stage spans and a safe upstream correlation ID without buffering', async () => {
    let now = 0
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
    const auth = access({
      authenticate: async () => { now += 3; return identity },
      assertCsrf: async () => { now += 2 },
      isActive: async () => { now += 5; return true },
    })
    const upstream = vi.fn(async () => {
      now += 7
      return new Response('synthetic', { headers: {
        'x-roro-request-id': 'a'.repeat(32),
        'server-timing': 'private_prompt;desc="never relay"',
        'set-cookie': 'private=never-relay',
      } })
    })
    try {
      const response = await relay(request('api/v1/chat', { method: 'POST',
        headers: { origin: 'http://localhost:3000' }, body: '{}' }), ['api','v1','chat'], upstream, auth)
      expect(response.headers.get('x-roro-request-id')).toBe('a'.repeat(32))
      expect(response.headers.get('server-timing')).toBe('proxy_auth;dur=5.000, proxy_body;dur=0.000, proxy_authorization;dur=5.000, upstream_headers;dur=7.000, proxy_headers_total;dur=17.000')
      expect(response.headers.has('set-cookie')).toBe(false)
      expect(await response.text()).toBe('synthetic')
    } finally { clock.mockRestore() }
  })

  it.each(['private-user-account', 'a'.repeat(500), 'a'.repeat(32) + ', private'])('does not expose an unsafe upstream request ID: %s', async id => {
    const response = await relay(request('api/v1/auth/me'), ['api','v1','auth','me'],
      vi.fn(async () => Response.json({ ok: true }, { headers: { 'x-roro-request-id': id } })))
    expect(response.headers.has('x-roro-request-id')).toBe(false)
    await response.json()
  })

  it.each(['instructions', 'cancel'])('protects active-turn %s mutations with website session, origin, CSRF and signed body', async action => {
    const path = `api/v1/chat/turns/00000000-0000-4000-8000-000000000001/${action}`
    const body = JSON.stringify({ session_id: 'test-session', instruction_id: '00000000-0000-4000-8000-000000000002', text: 'Avoid vocals.', after_sequence: 0 })
    const upstream = vi.fn(async (_url: URL | RequestInfo, options?: RequestInit) => {
      const assertion = new Headers(options?.headers).get('x-roro-bridge-assertion')!
      expect(JSON.parse(Buffer.from(assertion, 'base64url').toString())).toMatchObject({ sub: identity.userId, method: 'POST', path: '/' + path })
      expect(options?.body).toBeInstanceOf(Uint8Array)
      return Response.json({ status: 'updating', revision: 1, instructions: [] })
    })
    const auth = access()
    const response = await relay(request(path, { method: 'POST', headers: { origin: 'http://localhost:3000' }, body }), path.split('/'), upstream, auth)
    expect(response.status).toBe(200); expect(auth.assertCsrf).toHaveBeenCalledTimes(1)
    expect(auth.isActive).toHaveBeenCalled(); expect(upstream).toHaveBeenCalledTimes(1)
    await response.json()
    const denied = access({ assertCsrf: async () => { throw forbidden('Synthetic CSRF failure') } })
    expect((await relay(request(path, { method: 'POST', headers: { origin: 'http://localhost:3000' }, body }), path.split('/'), upstream, denied)).status).toBe(403)
    expect((await relay(request(path, { method: 'POST', headers: { origin: 'https://foreign.example' }, body }), path.split('/'), upstream)).status).toBe(403)
    expect((await relay(request(path), path.split('/'), upstream)).status).toBe(405)
  })

  it.each([
    { origin:'http://127.0.0.1:3000',host:'127.0.0.1:3000',origins:[] },
    { origin:'https://beta.roro.test',host:'beta.roro.test',origins:['https://beta.roro.test'] },
  ])('relays an authenticated mutation using the actual configured browser authority: $origin', async ({origin,host,origins}) => {
    const upstream=vi.fn(async()=>Response.json({reply:'Synthetic accepted response'}))
    const auth=access({connection:{websiteOrigins:origins,upstreamOrigin:'http://127.0.0.1:8000'}})
    const response=await relay(request('api/v1/chat',{method:'POST',headers:{Host:host,Origin:origin},body:'{}'}),['api','v1','chat'],upstream,auth)
    expect(response.status).toBe(200);expect(await response.json()).toMatchObject({reply:'Synthetic accepted response'})
    expect(auth.assertCsrf).toHaveBeenCalledTimes(1);expect(auth.authenticate).toHaveBeenCalledTimes(1)
    expect(upstream).toHaveBeenCalledTimes(1)
  })
  it('does not let forwarded hosts or a foreign actual host select an approved public origin', async () => {
    const upstream=vi.fn();const auth=access({connection:{websiteOrigins:['https://beta.roro.test'],upstreamOrigin:'http://127.0.0.1:8000'}})
    const response=await relay(request('api/v1/chat',{method:'POST',headers:{Host:'foreign.invalid',Origin:'https://beta.roro.test','x-forwarded-host':'beta.roro.test'},body:'{}'}),['api','v1','chat'],upstream,auth)
    expect(response.status).toBe(403);expect(auth.authenticate).not.toHaveBeenCalled();expect(upstream).not.toHaveBeenCalled()
  })
  it('blocks foreign/missing origins, nonlocal hosting and arbitrary endpoints', async () => {
    const upstream = vi.fn()
    for (const origin of [undefined, 'https://another-site.example']) {
      expect((await relay(request('api/v1/chat', { method: 'POST', headers: origin ? { origin } : {}, body: '{}' }), ['api', 'v1', 'chat'], upstream)).status).toBe(403)
    }
    expect((await relay(new Request('https://public.example/api/dj-bot/health'), ['health'], upstream)).status).toBe(403)
    expect((await relay(request('admin'), ['admin'], upstream)).status).toBe(404)
    expect((await relay(request('api/v1/sessions/a/../../admin'), ['api', 'v1', 'sessions', '../../admin'], upstream)).status).toBe(404)
    expect(upstream).not.toHaveBeenCalled()
  })

  it('requires the current website session even if an independent DJ cookie is present', async () => {
    const upstream = vi.fn()
    const response = await relay(request('api/v1/auth/me', { headers: { cookie: 'lyriclab_session=old-dj-login' } }),
      ['api', 'v1', 'auth', 'me'], upstream, access({ authenticate: async () => null }))
    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ code: 'auth_required' })
    expect(upstream).not.toHaveBeenCalled()
  })

  it('signs website IDs and canonical query/body without forwarding either login cookie', async () => {
    const upstream = vi.fn(async (url: URL | RequestInfo, options?: RequestInit) => {
      const headers = new Headers(options?.headers)
      for (const name of ['cookie', 'authorization', 'x-roro-csrf', 'x-csrf-token', 'x-forwarded-host']) expect(headers.has(name)).toBe(false)
      const assertion = headers.get('x-roro-bridge-assertion')!
      expect(headers.get('x-roro-bridge-signature')).toBe(createHmac('sha256', secret).update(assertion).digest('hex'))
      const claims = JSON.parse(Buffer.from(assertion, 'base64url').toString())
      expect(claims).toMatchObject({ v: 1, iss: 'roro-website', aud: 'dj-api', sub: identity.userId, sid: identity.sessionId,
        method: 'GET', path: '/api/v1/sessions?limit=20&offset=2', body_sha256: bodyDigest(new Uint8Array()) })
      expect(claims.exp - claims.iat).toBe(30)
      expect(url.toString()).toBe('http://127.0.0.1:8000/api/v1/sessions?limit=20&offset=2')
      return Response.json({ sessions: [] }, { headers: { 'set-cookie': 'lyriclab_session=do-not-relay' } })
    })
    const response = await relay(request('api/v1/sessions?offset=2&limit=20&url=https://bad.example', {
      headers: { cookie: 'roro_session=private; lyriclab_session=stale', 'x-roro-csrf': 'private', 'x-csrf-token': 'private', 'x-forwarded-host': 'bad.example' },
    }), ['api', 'v1', 'sessions'], upstream)
    expect(response.status).toBe(200)
    expect(response.headers.has('set-cookie')).toBe(false)
    await response.json()
  })

  it('checks website CSRF before mutation and refuses independent DJ login, logout and bearer credentials', async () => {
    const upstream = vi.fn()
    const csrf = vi.fn(async () => { throw forbidden('Website CSRF was not verified.') })
    expect((await relay(request('api/v1/chat', { method: 'POST', headers: { origin: 'http://localhost:3000' }, body: '{}' }), ['api', 'v1', 'chat'], upstream, access({ assertCsrf: csrf }))).status).toBe(403)
    expect(csrf).toHaveBeenCalledOnce()
    for (const endpoint of ['login', 'logout']) {
      expect((await relay(request(`api/v1/auth/${endpoint}`, { method: 'POST', headers: { origin: 'http://localhost:3000' }, body: '{}' }), ['api', 'v1', 'auth', endpoint], upstream)).status).toBe(409)
    }
    expect((await relay(request('api/v1/auth/me', { headers: { authorization: 'Bearer synthetic' } }), ['api', 'v1', 'auth', 'me'], upstream)).status).toBe(403)
    expect(upstream).not.toHaveBeenCalled()
  })

  it('rejects revocation during upload before contacting DJ and fails closed on website DB outages', async () => {
    const upstream = vi.fn()
    expect((await relay(request('api/v1/chat', { method: 'POST', headers: { origin: 'http://localhost:3000' }, body: '{}' }), ['api', 'v1', 'chat'], upstream, access({ isActive: async () => false }))).status).toBe(401)
    const response = await relay(request('api/v1/auth/me'), ['api', 'v1', 'auth', 'me'], upstream,
      access({ authenticate: async () => { throw new Error('private database details') } }))
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ code: 'auth_unavailable' })
    expect(response.headers.get('retry-after')).toBe('2')
    expect(upstream).not.toHaveBeenCalled()
  })

  it('bounds chunked chat bodies as well as declared lengths', async () => {
    const cancelled = vi.fn()
    const body = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array(65537)) }, cancel: cancelled })
    const upstream = vi.fn()
    const incoming = new Request(base + 'api/v1/chat', { method: 'POST', headers: { origin: 'http://localhost:3000' }, body, duplex: 'half' } as RequestInit)
    expect((await relay(incoming, ['api', 'v1', 'chat'], upstream)).status).toBe(413)
    expect(cancelled).toHaveBeenCalled()
    expect(upstream).not.toHaveBeenCalled()
  })

  it('preserves multipart boundaries and signs the exact uploaded bytes', async () => {
    const form = new FormData()
    form.append('file', new Blob(['synthetic-audio']), 'integration.wav')
    const upstream = vi.fn(async (_url: URL | RequestInfo, options?: RequestInit) => {
      const reconstructed = new Request('http://127.0.0.1:8000/api/v1/audio/analyze', options as RequestInit)
      const bytes = new Uint8Array(await reconstructed.clone().arrayBuffer())
      const claims = JSON.parse(Buffer.from(new Headers(options?.headers).get('x-roro-bridge-assertion')!, 'base64url').toString())
      expect(claims.body_sha256).toBe(bodyDigest(bytes))
      expect(await ((await reconstructed.formData()).get('file') as File).text()).toBe('synthetic-audio')
      return Response.json({ measured: true })
    })
    const response = await relay(request('api/v1/audio/analyze', { method: 'POST', headers: { origin: 'http://localhost:3000' }, body: form }), ['api', 'v1', 'audio', 'analyze'], upstream)
    expect(response.status).toBe(200)
    await response.json()
  })

  it('streams the first chunk without waiting for completion and propagates Stop', async () => {
    const cancelled = vi.fn()
    const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new TextEncoder().encode('{"type":"delta"}\n')) }, cancel: cancelled })
    let upstreamSignal: AbortSignal | null | undefined
    const upstream = vi.fn(async (_url: URL | RequestInfo, options?: RequestInit) => {
      upstreamSignal = options?.signal
      return new Response(stream, { headers: { 'content-type': 'application/x-ndjson', 'content-length': '999' } })
    })
    const response = await relay(request('api/v1/chat/stream', { method: 'POST', headers: { origin: 'http://localhost:3000' }, body: '{}' }), ['api', 'v1', 'chat', 'stream'], upstream)
    const reader = response.body!.getReader()
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('delta')
    expect(response.headers.has('content-length')).toBe(false)
    await reader.cancel()
    expect(cancelled).toHaveBeenCalled()
    expect(upstreamSignal?.aborted).toBe(true)
  })

  it('aborts a live stream on website logout and emits a typed auth error', async () => {
    vi.useFakeTimers()
    let active = true
    let signal: AbortSignal | null | undefined
    const upstream = vi.fn(async (_url: URL | RequestInfo, options?: RequestInit) => {
      signal = options?.signal
      const stream = new ReadableStream<Uint8Array>({ start(controller) {
        controller.enqueue(new TextEncoder().encode('{"type":"status","stage":"generation"}\n'))
        signal?.addEventListener('abort', () => controller.error(new Error('aborted')), { once: true })
      } })
      return new Response(stream, { headers: { 'content-type': 'application/x-ndjson' } })
    })
    const response = await relay(request('api/v1/chat/stream', { method: 'POST', headers: { origin: 'http://localhost:3000' }, body: '{}' }), ['api', 'v1', 'chat', 'stream'], upstream, access({ isActive: async () => active }))
    const reader = response.body!.getReader()
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('generation')
    active = false
    await vi.advanceTimersByTimeAsync(1000)
    expect(signal?.aborted).toBe(true)
    expect(JSON.parse(new TextDecoder().decode((await reader.read()).value))).toMatchObject({ type: 'auth_error', code: 'auth_expired' })
    expect((await reader.read()).done).toBe(true)
  })

  it('aborts private streaming on verification outage without reporting logout', async () => {
    vi.useFakeTimers()
    let unavailable = false
    const auth = access({ isActive: async () => { if (unavailable) throw new Error('private database detail'); return true } })
    let signal: AbortSignal | null | undefined
    const upstream = vi.fn(async (_url: URL | RequestInfo, options?: RequestInit) => {
      signal = options?.signal
      const stream = new ReadableStream<Uint8Array>({ start(controller) {
        controller.enqueue(new TextEncoder().encode('{"type":"status","stage":"generation"}\n'))
        signal?.addEventListener('abort', () => controller.error(new Error('aborted')), { once: true })
      } })
      return new Response(stream, { headers: { 'content-type': 'application/x-ndjson' } })
    })
    const response = await relay(request('api/v1/chat/stream', { method: 'POST', headers: { origin: 'http://localhost:3000' }, body: '{}' }), ['api', 'v1', 'chat', 'stream'], upstream, auth)
    const reader = response.body!.getReader()
    await reader.read()
    unavailable = true
    await vi.advanceTimersByTimeAsync(1000)
    expect(signal?.aborted).toBe(true)
    const event = JSON.parse(new TextDecoder().decode((await reader.read()).value))
    expect(event).toMatchObject({ type: 'error', code: 'auth_unavailable' })
    expect(event.message).not.toContain('Sign in again')
    expect(JSON.stringify(event)).not.toContain('private database detail')
    expect((await reader.read()).done).toBe(true)
  })

  it('keeps health public and sanitises local outage errors', async () => {
    const response = await relayDjRequest(request('health'), ['health'], vi.fn(async () => { throw new Error('private backend details') }))
    expect(response.status).toBe(503)
    expect(await response.text()).toContain('Start the local DJ bot')
  })
})

describe('private spoken-answer bridge', () => {
  const id = '00000000-0000-4000-8000-000000000001'
  it.each([
    ['api/v1/speech/status', 'GET'], ['api/v1/speech/jobs', 'POST'],
    [`api/v1/speech/jobs/${id}`, 'GET'], [`api/v1/speech/jobs/${id}`, 'DELETE'],
    [`api/v1/speech/jobs/${id}/chunks/0`, 'GET'], [`api/v1/speech/requests/${id}`, 'DELETE'],
  ])('authenticates %s %s and requires CSRF for mutations', async (path, method) => {
    const auth = access(); const upstream = vi.fn(async () => new Response('synthetic', { headers: { 'content-type': path.includes('chunks') ? 'audio/wav' : 'application/json' } }))
    const response = await relay(request(path, { method, ...(method === 'GET' ? {} : { headers: { origin: 'http://localhost:3000' }, body: '{}' }) }), path.split('/'), upstream, auth)
    expect(response.status).toBe(200); expect(auth.authenticate).toHaveBeenCalled(); expect(auth.assertCsrf).toHaveBeenCalledTimes(method === 'GET' ? 0 : 1)
    expect(response.headers.get('cache-control')).toBe('no-store'); await response.text()
    const denied = await relay(request(path, { method, ...(method === 'GET' ? {} : { headers: { origin: 'http://localhost:3000' }, body: '{}' }) }), path.split('/'), upstream,
      access({ authenticate: async () => null }))
    expect(denied.status).toBe(401)
  })
  it('forwards only a validated owned-history reference query', async () => {
    const path = 'api/v1/speech/messages'; const upstream = vi.fn(async (url: URL | RequestInfo) => {
      expect(String(url)).toContain('/api/v1/speech/messages?session_id=synthetic-session')
      expect(String(url)).not.toContain('private_text'); return Response.json({ messages: [] })
    })
    const response = await relay(request(path + '?session_id=synthetic-session&private_text=ignored'), path.split('/'), upstream)
    expect(response.status).toBe(200); await response.text()
    const bad = await relay(request(path + '?session_id=../foreign'), path.split('/'), upstream)
    expect(bad.status).toBe(422); expect(upstream).toHaveBeenCalledTimes(1)
  })
  it('denies cross-origin mutations, unsupported methods and arbitrary chunk paths', async () => {
    const upstream = vi.fn(async () => Response.json({}))
    const path = 'api/v1/speech/jobs'
    expect((await relay(request(path, { method: 'POST', headers: { origin: 'https://other.example' }, body: '{}' }), path.split('/'), upstream)).status).toBe(403)
    expect((await relay(request(path), path.split('/'), upstream)).status).toBe(405)
    expect((await relay(request(`api/v1/speech/jobs/${id}/chunks/private.wav`), ['api','v1','speech','jobs',id,'chunks','private.wav'], upstream)).status).toBe(404)
    expect(upstream).not.toHaveBeenCalled()
  })
})
