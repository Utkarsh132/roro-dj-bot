import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { prepareUpload, safeUploadEnvelope, uploadResumable, validAcceptedUpload, validUploadStatus } from './resumable-upload-client'
import { UPLOAD_CHUNK_BYTES } from './upload-hash'

const bytes = Buffer.alloc(UPLOAD_CHUNK_BYTES + 17, 43)
const file = new File([bytes], 'synthetic.wav')
const hash = { byteSize: file.size, sha256: createHash('sha256').update(bytes).digest('hex'), partHashes: [
  createHash('sha256').update(bytes.subarray(0, UPLOAD_CHUNK_BYTES)).digest('hex'), createHash('sha256').update(bytes.subarray(UPLOAD_CHUNK_BYTES)).digest('hex')] }
const status = (completedParts: number[] = []) => ({ id: 'own-reservation', state: 'OPEN', byteSize: file.size, sha256: hash.sha256,
  chunkSize: UPLOAD_CHUNK_BYTES, totalParts: 2, completedParts, expiresAt: '2026-10-14T16:00:00Z' })
const asset = { id: 'own-asset', purpose: 'AUDIO_MASTER', status: 'READY', byteSize: file.size, mimeType: 'audio/wav', originalName: file.name, durationSeconds: null }
const requests: number[] = []
let xhrReply: unknown
let onSend: (() => void) | undefined
let workerReply: unknown
let workerThrows = false
const workers: FakeWorker[] = []
class FakeWorker extends EventTarget {
  terminated = false
  constructor() { super(); workers.push(this) }
  terminate() { this.terminated = true }
  postMessage() {
    if (workerThrows) throw Error('Synthetic clone failure')
    queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: workerReply })))
  }
}
class FakeXHR extends EventTarget {
  upload = new EventTarget(); status = 200; responseText = ''; timeout = 0; number = 0
  open(_method: string, url: string) { this.number = Number(url.split('/').at(-1)); requests.push(this.number) }
  setRequestHeader() {}
  send() {
    queueMicrotask(() => {
      if (onSend) { onSend(); return }
      this.responseText = JSON.stringify(xhrReply === undefined ? { upload: status([0, this.number].filter((n, i, list) => list.indexOf(n) === i)) } : xhrReply)
      this.dispatchEvent(new Event('load')); this.dispatchEvent(new Event('loadend'))
    })
  }
  abort() { this.dispatchEvent(new Event('abort')); this.dispatchEvent(new Event('loadend')) }
}
beforeEach(() => {
  requests.length = 0; workers.length = 0; xhrReply = undefined; onSend = undefined; workerThrows = false
  workerReply = { type: 'done', result: hash }
  vi.stubGlobal('Worker', FakeWorker); vi.stubGlobal('XMLHttpRequest', FakeXHR); vi.stubGlobal('document', { cookie: 'roro_csrf=synthetic' })
})
afterEach(() => vi.unstubAllGlobals())

describe('interrupted resumable upload recovery', () => {
  it('reselects a saved upload and sends only the missing part before acceptance', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ upload: status([0]) })).mockResolvedValueOnce(Response.json({ asset }))
    vi.stubGlobal('fetch', fetcher)
    expect(await uploadResumable(file, { purpose: 'AUDIO_MASTER', visibility: 'PRIVATE' })).toEqual(asset)
    expect(requests).toEqual([1]); expect(workers.every(w => w.terminated)).toBe(true)
    expect(JSON.parse(fetcher.mock.calls[0][1].body).sha256).toBe(hash.sha256)
  })
  it.each([null, {}, { upload: { ...status([1]), id: 'another-reservation' } }, { upload: { ...status([1]), sha256: 'a'.repeat(64) } }])('settles malformed or inconsistent chunk responses %j with a retry error', async reply => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ upload: status([0]) }))); xhrReply = reply
    await expect(uploadResumable(file, { purpose: 'AUDIO_MASTER', visibility: 'PRIVATE' })).rejects.toThrow('resume')
  })
  it.each([true, false])('discards only explicit cancellation (explicit=%s)', async explicit => {
    const abort = new AbortController()
    const fetcher = vi.fn().mockResolvedValue(Response.json({ upload: status([0]) })); vi.stubGlobal('fetch', fetcher)
    onSend = () => abort.abort(explicit ? 'discard-upload' : undefined)
    await expect(uploadResumable(file, { purpose: 'AUDIO_MASTER', visibility: 'PRIVATE', signal: abort.signal })).rejects.toThrow('cancelled')
    expect(fetcher.mock.calls.filter(call => call[1].method === 'DELETE')).toHaveLength(explicit ? 1 : 0)
  })
  it('refuses an accepted asset for a different size or purpose', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ upload: status([0, 1]) })).mockResolvedValueOnce(Response.json({ asset: { ...asset, byteSize: 1 } })))
    await expect(uploadResumable(file, { purpose: 'AUDIO_MASTER', visibility: 'PRIVATE' })).rejects.toThrow('recover')
    expect(requests).toEqual([])
  })
  it('restores an already completed result without sending chunks', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ upload: { ...status([0, 1]), state: 'COMPLETE', asset } })))
    expect(await uploadResumable(file, { purpose: 'AUDIO_MASTER', visibility: 'PRIVATE' })).toEqual(asset); expect(requests).toEqual([])
  })
  it.each([null, { type: 'done' }, { type: 'done', result: { ...hash, partHashes: [] } }])('terminates a worker returning invalid preparation %j', async reply => {
    workerReply = reply
    await expect(prepareUpload(file, { purpose: 'AUDIO_MASTER', visibility: 'PRIVATE' })).rejects.toThrow('prepared')
    expect(workers[0].terminated).toBe(true)
  })
  it('cleans worker/listener state after a structured-clone failure', async () => {
    workerThrows = true
    await expect(prepareUpload(file, { purpose: 'AUDIO_MASTER', visibility: 'PRIVATE' })).rejects.toThrow('browser')
    expect(workers[0].terminated).toBe(true)
  })
  it('accepts real status/asset shapes and refuses duplicate/out-of-range part evidence', () => {
    expect(safeUploadEnvelope(null)).toEqual({}); expect(validUploadStatus(status([0]))).toBe(true)
    expect(validUploadStatus(status([0, 0]))).toBe(false); expect(validUploadStatus(status([3]))).toBe(false)
    expect(validAcceptedUpload(asset, file.size, 'AUDIO_MASTER')).toBe(true)
    expect(validAcceptedUpload({ ...asset, status: 'PROCESSING' }, file.size, 'AUDIO_MASTER')).toBe(false)
  })
})
