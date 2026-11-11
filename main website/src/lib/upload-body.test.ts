import { describe, expect, it, vi } from 'vitest'
import { boundedUploadBody, peekUploadBody } from './upload-body'
import { admitUpload } from './upload-admission'

function request(body: ReadableStream<Uint8Array>, headers: Record<string,string> = {}, signal?: AbortSignal) { return new Request('http://localhost/upload', { method: 'POST', body, headers, signal, duplex: 'half' } as RequestInit) }
async function consume(body: ReadableStream<Uint8Array>) { const chunks: Uint8Array[] = []; const reader = body.getReader(); for (;;) { const next = await reader.read(); if (next.done) break; chunks.push(next.value) }; return Buffer.concat(chunks) }

describe('backpressured raw upload limits', () => {
  it('does not pull the body before its consumer asks, and forwards exact bytes', async () => {
    let calls = 0
    const source = new ReadableStream<Uint8Array>({ pull(c) { calls++; if (calls <= 3) c.enqueue(new Uint8Array([calls])); else c.close() } }, { highWaterMark: 0 })
    const body = boundedUploadBody(request(source), 3)
    await Promise.resolve(); expect(calls).toBe(0)
    const reader = body.getReader(); expect((await reader.read()).value).toEqual(new Uint8Array([1])); expect(calls).toBe(1)
    expect((await reader.read()).value).toEqual(new Uint8Array([2])); expect((await reader.read()).value).toEqual(new Uint8Array([3])); expect((await reader.read()).done).toBe(true)
  })
  it.each(['4', 'bad', '-1'])('rejects conflicting Content-Length %s before consuming', length => {
    const pull = vi.fn(); const source = new ReadableStream<Uint8Array>({ pull }, { highWaterMark: 0 })
    expect(() => boundedUploadBody(request(source, { 'content-length': length }), 3)).toThrow('size does not match'); expect(pull).not.toHaveBeenCalled()
  })
  it('rejects long and short bodies with upstream cancellation', async () => {
    for (const length of [2, 4]) {
      const cancel = vi.fn(); const source = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array(length)); if (length === 2) c.close() }, cancel })
      await expect(consume(boundedUploadBody(request(source), 3))).rejects.toMatchObject({ status: length === 2 ? 400 : 413 })
      if (length === 4) expect(cancel).toHaveBeenCalledOnce()
    }
  })
  it('times out stalled input and cancels a disconnected producer', async () => {
    const cancel = vi.fn(); const source = new ReadableStream<Uint8Array>({ cancel })
    await expect(consume(boundedUploadBody(request(source), 3, { deadlineMs: 1000, idleTimeoutMs: 15 }))).rejects.toMatchObject({ status: 408 }); expect(cancel).toHaveBeenCalledOnce()
    const controller = new AbortController(); const pending = consume(boundedUploadBody(request(new ReadableStream(), {}, controller.signal), 3)); controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  })
  it('peeks fragmented headers without losing, duplicating or accumulating the file', async () => {
    const bytes = Buffer.alloc(10_000, 7); bytes.write('RIFF'); bytes.write('WAVE', 8)
    let position = 0
    const source = new ReadableStream<Uint8Array>({ pull(c) { if (position >= bytes.length) { c.close(); return }; const end = Math.min(bytes.length, position + (position < 12 ? 1 : 1024)); c.enqueue(bytes.subarray(position, end)); position = end } }, { highWaterMark: 0 })
    const peek = await peekUploadBody(boundedUploadBody(request(source), bytes.length))
    expect(peek.prefix.byteLength).toBe(4096); expect(peek.prefix.subarray(8, 12).toString()).toBe('WAVE'); expect(position).toBeLessThan(bytes.length)
    expect(await consume(peek.body)).toEqual(bytes)
  })
  it.each([undefined, '', 0])('consumer cancellation reaches the request body for reason %j', async reason => {
    const cancel = vi.fn(); const body = boundedUploadBody(request(new ReadableStream({ cancel })), 3)
    await body.cancel(reason); expect(cancel).toHaveBeenCalledOnce()
  })
})

describe('upload admission before parsing', () => {
  it('bounds per-user and process work and releases reservations exactly once', () => {
    const first = admitUpload('owner-a'); expect(() => admitUpload('owner-a')).toThrow('upload is in progress')
    const second = admitUpload('owner-b'); expect(() => admitUpload('owner-c')).toThrow('upload is in progress')
    first(); first(); const third = admitUpload('owner-c'); third(); second()
    const next = admitUpload('owner-a'); next()
  })
})
