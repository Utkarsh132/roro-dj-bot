import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'
const mocks = vi.hoisted(() => ({ auth: vi.fn(), csrf: vi.fn(), upload: vi.fn(), rate: vi.fn() }))
vi.mock('@/lib/auth', () => ({ getAuth: mocks.auth, assertCsrf: mocks.csrf }))
vi.mock('@/lib/rate-limit', () => ({ enforceRateLimit: mocks.rate, rateLimitHeaders: () => ({}) }))
vi.mock('@/server/services/streamed-asset-service', () => ({ STREAM_UPLOAD_PURPOSES: ['AUDIO_MASTER', 'PROJECT_FILE'], streamAssetUpload: mocks.upload }))
import { POST } from './route'
const context = { params: Promise.resolve({}) }
function request(query = 'purpose=AUDIO_MASTER&visibility=PRIVATE', headers: Record<string,string> = {}) {
  return new Request(`http://localhost/api/assets/stream?${query}`, { method: 'POST', headers: { 'x-roro-upload-name': 'synthetic.wav', 'x-roro-upload-size': '44', ...headers }, body: new Uint8Array(44) }) as NextRequest
}
beforeEach(() => {
  vi.clearAllMocks(); mocks.auth.mockResolvedValue({ user: { id: 'owner-a' }, sessionId: 'session-a' }); mocks.csrf.mockResolvedValue(undefined)
  mocks.rate.mockResolvedValue({ allowed: true }); mocks.upload.mockResolvedValue({ asset: { id: 'synthetic', ownerId: 'owner-a', status: 'READY' }, variants: [] })
})
describe('website-authenticated raw upload route', () => {
  it('uses authoritative website owner/session, decoded header name and exact size', async () => {
    const response = await POST(request(undefined, { 'x-roro-upload-name': encodeURIComponent('synthetic ü.wav'), 'x-roro-owner-id': 'foreign' }), context)
    expect(response.status).toBe(201)
    expect(mocks.upload.mock.calls[0][0]).toEqual({ user: { id: 'owner-a' }, sessionId: 'session-a' })
    expect(mocks.upload.mock.calls[0][2]).toEqual({ purpose: 'AUDIO_MASTER', visibility: 'PRIVATE', filename: 'synthetic ü.wav', byteSize: 44 })
  })
  it('rejects guests before upload work', async () => {
    mocks.auth.mockResolvedValue(null); expect((await POST(request(), context)).status).toBe(401); expect(mocks.upload).not.toHaveBeenCalled()
  })
  it.each(['purpose=AUDIO_MASTER&visibility=PUBLIC', 'purpose=AUDIO_MASTER&visibility=PRIVATE&ownerId=foreign', 'purpose=AVATAR&visibility=PRIVATE'])('rejects unsafe or unrelated fields %s', async query => {
    expect((await POST(request(query), context)).status).toBe(422); expect(mocks.upload).not.toHaveBeenCalled()
  })
  it.each(['-1', 'abc', '9007199254740992'])('rejects malformed declared size %s', async size => {
    expect((await POST(request(undefined, { 'x-roro-upload-size': size }), context)).status).toBe(400); expect(mocks.upload).not.toHaveBeenCalled()
  })
  it('preserves CSRF enforcement through the existing mutation wrapper', async () => {
    const { forbidden } = await import('@/lib/errors'); mocks.csrf.mockRejectedValue(forbidden())
    expect((await POST(request(), context)).status).toBe(403); expect(mocks.upload).not.toHaveBeenCalled()
  })
  it('rejects malformed filename encoding and multipart before storage', async () => {
    expect((await POST(request(undefined, { 'x-roro-upload-name': '%' }), context)).status).toBe(400)
    expect((await POST(request(undefined, { 'content-type': 'multipart/form-data; boundary=test' }), context)).status).toBe(415)
    expect(mocks.upload).not.toHaveBeenCalled()
  })
  it('limits concurrent user uploads and releases admission when storage fails', async () => {
    let release!: () => void
    mocks.upload.mockImplementationOnce(async () => { await new Promise<void>(resolve => { release = resolve }); throw new Error('synthetic storage fault') })
    const first = POST(request(), context); await new Promise(resolve => setImmediate(resolve))
    expect((await POST(request(), context)).status).toBe(429); release(); expect((await first).status).toBe(500)
    expect((await POST(request(), context)).status).toBe(201)
  })
})
