import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthContext } from '@/lib/auth'
import type { DbClient } from '@/lib/db'

const mocks = vi.hoisted(() => ({ getStorage: vi.fn(), createAsset: vi.fn() }))
vi.mock('@/lib/storage', () => ({ getStorage: mocks.getStorage }))
vi.mock('./asset-service', () => ({ createAsset: mocks.createAsset, maxUploadBytesFor: () => 200 * 1024 * 1024 }))
vi.mock('./search-service', () => ({ indexEntity: vi.fn() }))
vi.mock('./email-service', () => ({ sendTemplatedEmail: vi.fn() }))
vi.mock('@/lib/badges', () => ({ syncBadges: vi.fn() }))
import { streamAssetUpload } from './streamed-asset-service'

const auth = { user: { id: 'owner-a' }, sessionId: 'session-a' } as AuthContext
const input = { purpose: 'AUDIO_MASTER', filename: 'synthetic.wav', visibility: 'PRIVATE', byteSize: 64 * 1024 } as const
const audio = Buffer.alloc(input.byteSize, 7); audio.write('RIFF'); audio.write('WAVE', 8)
function request(bytes = audio, signal?: AbortSignal) { let offset = 0; return new Request('http://localhost/upload', { method: 'POST', signal, body: new ReadableStream<Uint8Array>({ pull(c) { if (offset >= bytes.length) { c.close(); return }; const end = Math.min(offset + 1024, bytes.length); c.enqueue(bytes.subarray(offset, end)); offset = end } }, { highWaterMark: 0 }), duplex: 'half' } as RequestInit) }
function fixture() {
  const state = { ready: false, failed: false, written: false, deleted: false, authority: true, missing: false, dbFail: false, storedFail: false, cleanupUnavailable: false }
  const order: string[] = []
  const storage = { bucket: 'synthetic',
    putStream: vi.fn(async (key: string, stream: ReadableStream<Uint8Array>) => {
      order.push('put'); if (state.storedFail) throw new Error('synthetic storage failure')
      const hash = createHash('sha256'); const reader = stream.getReader(); let bytes = 0
      try { for (;;) { const next = await reader.read(); if (next.done) break; bytes += next.value.byteLength; hash.update(next.value) } } finally { reader.releaseLock() }
      state.written = true; return { key, bucket: 'synthetic', byteSize: bytes, sha256: hash.digest('hex') }
    }),
    stat: vi.fn(async () => { order.push('stat'); return state.missing ? null : { byteSize: input.byteSize } }),
    delete: vi.fn(async () => { state.deleted = true; state.written = false; order.push('delete') }),
  }
  const asset = { id: 'synthetic-asset', ownerId: auth.user.id, originalName: input.filename, storageKey: 'synthetic-key', status: 'UPLOADING' }
  const client = {
    $queryRaw: vi.fn(async (query: { values: unknown[] }) => { void query; order.push('authority'); return state.authority ? [{ id: 'synthetic-authority' }] : [] }),
    asset: {
      update: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: { sha256: string } }) => {
        expect(where).toMatchObject({ id: asset.id, ownerId: auth.user.id, status: 'UPLOADING' }); expect(state.written).toBe(true)
        if (state.dbFail) throw new Error('synthetic database write failure')
        state.ready = true; order.push('ready'); return { ...asset, status: 'READY', sha256: data.sha256, mimeType: 'audio/wav' }
      }),
      updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        expect(where).toMatchObject({ id: asset.id, ownerId: auth.user.id, storageKey: asset.storageKey, storageBucket: storage.bucket, status: 'UPLOADING' })
        expect(data).toEqual({ status: 'FAILED', metadata: { temporary: true } })
        if (state.cleanupUnavailable) throw new Error('synthetic cleanup authority outage')
        if (state.ready) return { count: 0 }
        state.failed = true; order.push('failed'); return { count: 1 }
      }),
    },
  }
  mocks.getStorage.mockReturnValue(storage)
  mocks.createAsset.mockImplementation(async (actor, data) => { expect(actor.id).toBe(auth.user.id); expect(data.visibility).toBe('PRIVATE'); return { asset, storageKey: asset.storageKey } })
  return { state, order, storage, client: client as unknown as DbClient, query: client.$queryRaw }
}
beforeEach(() => vi.clearAllMocks())

describe('private streamed asset readiness and recovery', () => {
  it.each([['FORM','AIFF','audio/aiff'],['FORM','AIFC','audio/aiff'],['RIFX','WAVE','audio/wav'],['RF64','WAVE','audio/wav']])('preserves supported audio containers %s/%s',async (container,kind,mime)=>{
    const f=fixture();const bytes=Buffer.from(audio);bytes.write(container,0);bytes.write(kind,8)
    await streamAssetUpload(auth,request(bytes),input,f.client)
    expect(mocks.createAsset).toHaveBeenCalledWith(auth.user,expect.objectContaining({mimeType:mime}),f.client)
    expect(f.state.ready).toBe(true)
  })
  it('streams exact bytes and hash, checks storage and current authority before READY', async () => {
    const f = fixture(); const result = await streamAssetUpload(auth, request(), input, f.client)
    expect(result.asset).toMatchObject({ ownerId: auth.user.id, status: 'READY', sha256: createHash('sha256').update(audio).digest('hex') })
    expect(f.order).toEqual(['put', 'stat', 'authority', 'authority', 'ready']); expect(f.state.deleted).toBe(false)
    expect(f.query.mock.calls[0][0].values).toContain(auth.user.id); expect(f.query.mock.calls[1][0].values).toContain(auth.sessionId)
    // A valid active/accepted upload never opts into age-based cleanup.
    expect(mocks.createAsset.mock.calls[0][1]).not.toHaveProperty('metadata.temporary')
  })
  it.each(['missing', 'dbFail', 'storedFail'])('cleans only its new object and marks the row failed after %s', async failure => {
    const f = fixture(); f.state[failure as 'missing' | 'dbFail' | 'storedFail'] = true
    await expect(streamAssetUpload(auth, request(), input, f.client)).rejects.toBeTruthy()
    expect(f.state).toMatchObject({ ready: false, failed: true, deleted: true, written: false })
  })
  it('preserves an accepted READY object when the commit succeeds but its acknowledgement fails', async () => {
    const f = fixture()
    const client = { ...f.client, $transaction: async <T>(fn: (tx: DbClient) => Promise<T>) => {
      await fn(f.client) // The writes committed; only the acknowledgement fails.
      throw new Error('synthetic lost commit acknowledgement')
    } } as unknown as DbClient
    await expect(streamAssetUpload(auth, request(), input, client)).rejects.toThrow('lost commit acknowledgement')
    expect(f.state).toMatchObject({ ready: true, failed: false, written: true, deleted: false })
    expect(f.storage.delete).not.toHaveBeenCalled()
  })
  it('preserves attributable bytes when database outcome cannot be verified during recovery', async () => {
    const f = fixture(); f.state.dbFail = true; f.state.cleanupUnavailable = true
    await expect(streamAssetUpload(auth, request(), input, f.client)).rejects.toThrow('database write failure')
    expect(f.state).toMatchObject({ ready: false, failed: false, written: true, deleted: false })
    expect(f.storage.delete).not.toHaveBeenCalled()
  })
  it('refuses finalization after logout without leaving READY bytes', async () => {
    const f = fixture(); f.state.authority = false
    await expect(streamAssetUpload(auth, request(), input, f.client)).rejects.toMatchObject({ status: 401 })
    expect(f.state).toMatchObject({ ready: false, failed: true, deleted: true })
  })
  it('cleans up a truncated body without finalizing', async () => {
    const f = fixture(); await expect(streamAssetUpload(auth, request(audio.subarray(0, 8192)), input, f.client)).rejects.toMatchObject({ status: 400 })
    expect(f.state.ready).toBe(false); expect(f.state.failed).toBe(true)
  })
  it('rejects non-audio content before reserving an asset', async () => {
    const f = fixture(); await expect(streamAssetUpload(auth, request(Buffer.alloc(input.byteSize, 3)), input, f.client)).rejects.toMatchObject({ status: 415 })
    expect(mocks.createAsset).not.toHaveBeenCalled(); expect(f.storage.putStream).not.toHaveBeenCalled()
  })
  it('honours cancellation before final persistence and removes its upload', async () => {
    const f = fixture(); const controller = new AbortController(); const stat = f.storage.stat.getMockImplementation()!
    f.storage.stat.mockImplementationOnce(async () => { const result = await stat(); controller.abort(); return result })
    await expect(streamAssetUpload(auth, request(audio, controller.signal), input, f.client)).rejects.toMatchObject({ name: 'AbortError' })
    expect(f.state).toMatchObject({ ready: false, failed: true, deleted: true })
  })
  it('rejects size ceilings and unavailable stream drivers before any body read', async () => {
    const f = fixture(); const pull = vi.fn(); const body = () => new Request('http://localhost/upload', { method: 'POST', body: new ReadableStream({ pull }, { highWaterMark: 0 }), duplex: 'half' } as RequestInit)
    await expect(streamAssetUpload(auth, body(), { ...input, byteSize: 201 * 1024 * 1024 }, f.client)).rejects.toMatchObject({ status: 413 })
    mocks.getStorage.mockReturnValue({ bucket: 'synthetic' }); await expect(streamAssetUpload(auth, body(), input, f.client)).rejects.toMatchObject({ status: 500 }); expect(pull).not.toHaveBeenCalled()
  })
})
