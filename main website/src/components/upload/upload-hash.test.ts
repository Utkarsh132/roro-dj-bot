import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { hashUploadBlob, UPLOAD_CHUNK_BYTES } from './upload-hash'

describe('bounded file identity for resume', () => {
  it.each([1, 63, 64, 65, UPLOAD_CHUNK_BYTES - 1, UPLOAD_CHUNK_BYTES, UPLOAD_CHUNK_BYTES + 193])('matches whole and part SHA-256 for %i bytes', async size => {
    const bytes = Buffer.alloc(size)
    for (let i = 0; i < size; i++) bytes[i] = i * 29 % 251
    const blob = new Blob([bytes]); const progress: number[] = []
    const result = await hashUploadBlob(blob, p => progress.push(p))
    expect(result.sha256).toBe(createHash('sha256').update(bytes).digest('hex'))
    expect(result.partHashes).toEqual(Array.from({ length: Math.ceil(size / UPLOAD_CHUNK_BYTES) }, (_, n) =>
      createHash('sha256').update(bytes.subarray(n * UPLOAD_CHUNK_BYTES, (n + 1) * UPLOAD_CHUNK_BYTES)).digest('hex')))
    expect(progress.at(-1)).toBe(100)
    expect(result.byteSize).toBe(size)
  })
  it('never reads a whole multi-chunk file and stops before another read after cancellation', async () => {
    const controller = new AbortController(); const reads: number[] = []
    const blob = { size: UPLOAD_CHUNK_BYTES * 3, slice(start: number, end: number) {
      reads.push(end - start)
      return { arrayBuffer: async () => new ArrayBuffer(end - start) }
    }, arrayBuffer: () => { throw Error('Full-file buffering is forbidden') } } as unknown as Blob
    await expect(hashUploadBlob(blob, () => controller.abort(), controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(reads).toEqual([UPLOAD_CHUNK_BYTES])
  })
  it('changes identity when equally named and sized content changes', async () => {
    expect((await hashUploadBlob(new Blob(['first']))).sha256).not.toBe((await hashUploadBlob(new Blob(['other']))).sha256)
  })
})
