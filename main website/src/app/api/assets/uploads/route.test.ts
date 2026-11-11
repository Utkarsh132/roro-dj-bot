import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'
const mocks = vi.hoisted(() => ({ auth: vi.fn(), csrf: vi.fn(), rate: vi.fn(), create: vi.fn(), status: vi.fn(), part: vi.fn(), complete: vi.fn(), cancel: vi.fn() }))
vi.mock('@/lib/auth', () => ({ getAuth: mocks.auth, assertCsrf: mocks.csrf }))
vi.mock('@/lib/rate-limit', () => ({ enforceRateLimit: mocks.rate, rateLimitHeaders: () => ({}) }))
vi.mock('@/server/services/streamed-asset-service', () => ({ STREAM_UPLOAD_PURPOSES: ['AUDIO_MASTER', 'PROJECT_FILE'] }))
vi.mock('@/server/services/resumable-upload-service', () => ({ createUploadReservation: mocks.create, getUploadStatus: mocks.status, putUploadPart: mocks.part,
  completeUploadReservation: mocks.complete, cancelUploadReservation: mocks.cancel }))
import { POST } from './route'
import { GET, DELETE } from './[id]/route'
import { PUT } from './[id]/parts/[number]/route'
import { POST as COMPLETE } from './[id]/complete/route'

const id = 'c0000000000000000000000001'
const input = { purpose: 'AUDIO_MASTER', visibility: 'PRIVATE', filename: 'synthetic.wav', byteSize: 4096, sha256: 'a'.repeat(64) }
const context = () => ({ params: Promise.resolve({ id }) })
const partContext = () => ({ params: Promise.resolve({ id, number: '0' }) })
function request(method = 'POST', headers: Record<string, string> = {}, payload: unknown = input) {
  return new Request('http://localhost/api/assets/uploads', { method, headers: { 'content-type': 'application/json', ...headers },
    ...(method === 'GET' || method === 'DELETE' ? {} : { body: JSON.stringify(payload) }) }) as NextRequest
}
function chunk(headers: Record<string, string> = {}) {
  return new Request('http://localhost/api/assets/uploads/part', { method: 'PUT', body: new Uint8Array(4096), headers: { 'content-type': 'application/octet-stream',
    'x-roro-upload-offset': '0', 'x-roro-upload-size': '4096', 'x-roro-upload-sha256': 'a'.repeat(64), ...headers } }) as NextRequest
}
beforeEach(() => {
  vi.clearAllMocks(); mocks.auth.mockResolvedValue({ user: { id: 'owner-a' }, sessionId: 'session-a' }); mocks.csrf.mockResolvedValue(undefined)
  mocks.rate.mockResolvedValue({ allowed: true }); mocks.create.mockResolvedValue({ id, state: 'OPEN', completedParts: [] })
  mocks.status.mockResolvedValue({ id, state: 'OPEN', completedParts: [0] }); mocks.part.mockResolvedValue({ id, state: 'OPEN', completedParts: [0] })
  mocks.complete.mockResolvedValue({ asset: { id: 'synthetic-asset', status: 'READY' }, variants: [], upload: { id, state: 'COMPLETE' } })
  mocks.cancel.mockResolvedValue({ id, state: 'CANCELLED' })
})
describe('resumable routes retain existing website authority, bounds and privacy', () => {
  it('reserves a strict private file identity using only the verified website session', async () => {
    const response = await POST(request('POST', { 'x-roro-owner-id': 'foreign' }), { params: Promise.resolve({}) })
    expect(response.status).toBe(201); expect(mocks.create.mock.calls[0]).toEqual([{ user: { id: 'owner-a' }, sessionId: 'session-a' }, input])
  })
  it.each([{ ...input, ownerId: 'foreign' }, { ...input, visibility: 'PUBLIC' }, { ...input, sha256: 'bad' }, { ...input, purpose: 'AUDIO_PREVIEW' }])('refuses client authority/generated/public fields %#', async payload => {
    expect((await POST(request('POST', {}, payload), { params: Promise.resolve({}) })).status).toBe(422); expect(mocks.create).not.toHaveBeenCalled()
  })
  it('bounds JSON before reservation creation', async () => {
    expect((await POST(request('POST', {}, { ...input, extra: 'x'.repeat(70_000) }), { params: Promise.resolve({}) })).status).toBe(413)
    expect(mocks.create).not.toHaveBeenCalled()
  })
  it.each(['reserve', 'status', 'part', 'complete', 'cancel'])('refuses guest %s before private work', async action => {
    mocks.auth.mockResolvedValue(null)
    const response = action === 'reserve' ? await POST(request(), { params: Promise.resolve({}) }) : action === 'status' ? await GET(request('GET'), context())
      : action === 'part' ? await PUT(chunk(), partContext()) : action === 'complete' ? await COMPLETE(request(), context()) : await DELETE(request('DELETE'), context())
    expect(response.status).toBe(401); expect(mocks.create).not.toHaveBeenCalled(); expect(mocks.status).not.toHaveBeenCalled(); expect(mocks.part).not.toHaveBeenCalled(); expect(mocks.complete).not.toHaveBeenCalled(); expect(mocks.cancel).not.toHaveBeenCalled()
  })
  it('forwards exact chunk bounds and returns owner-only no-store status', async () => {
    const response = await PUT(chunk(), partContext()); expect(response.status).toBe(200)
    expect(mocks.part.mock.calls[0][0]).toEqual({ user: { id: 'owner-a' }, sessionId: 'session-a' })
    expect(mocks.part.mock.calls[0][1]).toBe(id); expect(mocks.part.mock.calls[0][2]).toBe(0)
    expect(mocks.part.mock.calls[0][4]).toEqual({ offset: 0, byteSize: 4096, sha256: 'a'.repeat(64) })
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect((await GET(request('GET'), context())).headers.get('cache-control')).toBe('private, no-store')
  })
  it.each(['-1', 'abc', '9007199254740992'])('rejects malformed chunk size %s before body consumption', async size => {
    expect((await PUT(chunk({ 'x-roro-upload-size': size }), partContext())).status).toBe(400); expect(mocks.part).not.toHaveBeenCalled()
  })
  it('keeps CSRF checks on creation, chunk, finalization and cancellation', async () => {
    const { forbidden } = await import('@/lib/errors'); mocks.csrf.mockRejectedValue(forbidden())
    expect((await POST(request(), { params: Promise.resolve({}) })).status).toBe(403)
    expect((await PUT(chunk(), partContext())).status).toBe(403)
    expect((await COMPLETE(request(), context())).status).toBe(403)
    expect((await DELETE(request('DELETE'), context())).status).toBe(403)
  })
  it('releases upload admission after a finalization outage and protects concurrent same-user operations', async () => {
    let release!: () => void
    mocks.complete.mockImplementationOnce(async () => { await new Promise<void>(r => { release = r }); throw new Error('synthetic unavailable') })
    const first = COMPLETE(request(), context()); await new Promise(r => setImmediate(r))
    expect((await PUT(chunk(), partContext())).status).toBe(429); release(); expect((await first).status).toBe(500)
    expect((await COMPLETE(request(), context())).status).toBe(200)
  })
})
