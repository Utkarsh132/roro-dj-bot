import { describe, expect, it, vi } from 'vitest'
import { boundedMultipart } from './bounded-multipart'

function request(body: ReadableStream<Uint8Array>, headers: Record<string,string> = {}, signal?: AbortSignal) {
  return new Request('http://localhost/upload', { method:'POST', headers: { 'content-type':'multipart/form-data; boundary=test', ...headers }, body, signal, duplex:'half' } as RequestInit)
}
describe('bounded multipart wire reads', () => {
  it('rejects declared size before reading', async () => {
    const pull = vi.fn()
    const body = new ReadableStream({ pull }, { highWaterMark:0 })
    await expect(boundedMultipart(request(body, { 'content-length':'101' }), { maxBytes:100 })).rejects.toMatchObject({ status:413 })
    expect(pull).not.toHaveBeenCalled()
  })
  it('counts streamed chunks even without or below declared size, cancels before parsing', async () => {
    for (const headers of [{}, { 'content-length':'1' }] as Record<string,string>[]) {
      const cancel=vi.fn()
      const stream=new ReadableStream({ start(c) { c.enqueue(new Uint8Array(80)); c.enqueue(new Uint8Array(80)) }, cancel })
      await expect(boundedMultipart(request(stream,headers), { maxBytes:100 })).rejects.toMatchObject({ status:413 })
      expect(cancel).toHaveBeenCalledOnce()
    }
  })
  it('times out a stalled body and propagates cancellation', async () => {
    const cancel=vi.fn()
    await expect(boundedMultipart(request(new ReadableStream({ cancel })), { maxBytes:100, deadlineMs:15 })).rejects.toMatchObject({ status:408 })
    expect(cancel).toHaveBeenCalledOnce()
    const controller=new AbortController()
    const pending=boundedMultipart(request(new ReadableStream(), {}, controller.signal), { maxBytes:100 })
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name:'AbortError' })
  })
  it('parses one complete bounded body and rejects malformed multipart', async () => {
    const encoder=new TextEncoder()
    const data='--test\r\nContent-Disposition: form-data; name="purpose"\r\n\r\nAUDIO_MASTER\r\n--test--\r\n'
    const body=new ReadableStream<Uint8Array>({ start(c) { c.enqueue(encoder.encode(data)); c.close() } })
    expect((await boundedMultipart(request(body), { maxBytes:1000 })).get('purpose')).toBe('AUDIO_MASTER')
    const malformed=new ReadableStream<Uint8Array>({ start(c) { c.enqueue(encoder.encode('invalid')); c.close() } })
    await expect(boundedMultipart(request(malformed), { maxBytes:100 })).rejects.toMatchObject({ status:400 })
  })
})
