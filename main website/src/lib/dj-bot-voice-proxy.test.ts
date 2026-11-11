import { afterEach, describe, expect, it, vi } from 'vitest'
import { relayDjRequest, type DJWebsiteAccess } from './dj-bot-proxy'
import { forbidden } from './errors'
import { bodyDigest } from './dj-bot-trust'

const origin = 'http://localhost:3000'
const identity = { userId: 'synthetic-owner', sessionId: 'synthetic-session' }
function access(changes: Partial<DJWebsiteAccess> = {}): DJWebsiteAccess {
  return { authenticate: async () => identity, assertCsrf: async () => {}, isActive: async () => true,
    secret: () => 'synthetic-voice-key-at-least-thirty-two-characters', ...changes }
}
function upload(init: RequestInit = {}) {
  const form = new FormData(); form.set('file', new Blob(['synthetic recording'], { type: 'audio/webm' }), 'voice.webm')
  return new Request(origin + '/api/dj-bot/api/v1/voice/transcribe', { method: 'POST', headers: { Origin: origin }, body: form, ...init })
}
afterEach(() => vi.restoreAllMocks())

describe('authenticated local voice proxy', () => {
  it('relays exact multipart bytes and existing immutable website identity with a bounded speech deadline', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    const upstream = vi.fn(async (_target, options?: RequestInit) => {
      const headers = new Headers(options?.headers)
      const assertion = JSON.parse(Buffer.from(headers.get('x-roro-bridge-assertion')!, 'base64url').toString())
      expect(assertion).toMatchObject({ sub: identity.userId, sid: identity.sessionId, path: '/api/v1/voice/transcribe', method: 'POST' })
      expect(assertion.body_sha256).toBe(bodyDigest(options!.body as unknown as Uint8Array))
      expect(headers.has('cookie')).toBe(false); expect(headers.has('authorization')).toBe(false)
      return Response.json({ text: 'synthetic speech', requires_review: true })
    })
    const response = await relayDjRequest(upload(), ['api', 'v1', 'voice', 'transcribe'], upstream, access())
    expect(response.status).toBe(200); expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ text: 'synthetic speech', requires_review: true })
    expect(timeout).toHaveBeenCalledWith(50_000)
  })

  it.each([
    { authenticate: async () => null },
    { isActive: async () => false },
    { assertCsrf: async () => { throw forbidden('Synthetic CSRF denial') } },
  ])('denies guest, revoked, and CSRF-invalid uploads before upstream work', async changes => {
    const upstream = vi.fn()
    const response = await relayDjRequest(upload(), ['api', 'v1', 'voice', 'transcribe'], upstream, access(changes))
    expect([401, 403]).toContain(response.status); expect(upstream).not.toHaveBeenCalled()
  })

  it('rejects a foreign origin and oversized body without contacting STT', async () => {
    const upstream = vi.fn()
    const foreign = await relayDjRequest(upload({ headers: { Origin: 'https://foreign.invalid' } }), ['api', 'v1', 'voice', 'transcribe'], upstream, access())
    const large = await relayDjRequest(upload({ headers: { Origin: origin, 'Content-Length': String(5 * 1024 * 1024) } }), ['api', 'v1', 'voice', 'transcribe'], upstream, access())
    expect(foreign.status).toBe(403); expect(large.status).toBe(413); expect(upstream).not.toHaveBeenCalled()
  })

  it('protects availability with the website login and does not broaden arbitrary endpoints', async () => {
    const upstream = vi.fn(async () => Response.json({ available: true, remote_audio: false }))
    const request = new Request(origin + '/api/dj-bot/api/v1/voice/status')
    const response = await relayDjRequest(request, ['api', 'v1', 'voice', 'status'], upstream, access())
    expect(await response.json()).toEqual({ available: true, remote_audio: false })
    expect((await relayDjRequest(request, ['api', 'v1', 'voice', 'status'], upstream, access({ authenticate: async () => null }))).status).toBe(401)
    expect((await relayDjRequest(request, ['api', 'v1', 'voice', 'private-audio'], upstream, access())).status).toBe(404)
  })
})
