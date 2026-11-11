import { describe, expect, it, vi } from 'vitest'
import { readBoundedBody, readBoundedText } from './request-body'
import { parseJsonBody, z } from './validation'
function request(body: ReadableStream<Uint8Array>, headers: Record<string,string> = {}, signal?: AbortSignal) {
 return new Request('http://localhost/test', { method:'POST', body, headers, signal, duplex:'half' } as RequestInit)
}
function bytes(data: Uint8Array) { return new ReadableStream<Uint8Array>({ start(c) { c.enqueue(data); c.close() } }) }
describe('preparse wire bounds', () => {
 it.each(['1001','NaN','-1','9007199254740992'])('rejects unsafe content length %s before pull', async (length) => {
  const pull=vi.fn(); const body=new ReadableStream<Uint8Array>({ pull }, { highWaterMark:0 })
  await expect(readBoundedBody(request(body,{'content-length':length}),{maxBytes:1000})).rejects.toMatchObject({status: length==='1001'?413:400})
  expect(pull).not.toHaveBeenCalled()
 })
 it.each([{}, {'content-length':'1'}])('limits actual chunk bytes despite length %j', async (headers) => {
  const cancel=vi.fn(); const body=new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array(80)); c.enqueue(new Uint8Array(80)) }, cancel })
  await expect(readBoundedBody(request(body,headers as Record<string,string>),{maxBytes:100})).rejects.toMatchObject({status:413}); expect(cancel).toHaveBeenCalledOnce()
 })
 it('retains original whitespace, BOM and UTF8 for signatures; rejects malformed UTF8', async () => {
  const wire=new TextEncoder().encode('\ufeff { "note": "é" }\r\n')
  expect(await readBoundedBody(request(bytes(wire)),{maxBytes:100})).toEqual(Buffer.from(wire))
  expect(await readBoundedText(request(bytes(wire)),{maxBytes:100})).toBe('\ufeff { "note": "é" }\r\n')
  await expect(readBoundedText(request(bytes(new Uint8Array([0xff]))),{maxBytes:100})).rejects.toMatchObject({status:400})
 })
 it('stalled read and idle timeout cancel upstream; abort propagates', async () => {
  const cancel=vi.fn(); await expect(readBoundedBody(request(new ReadableStream({cancel})),{maxBytes:100,deadlineMs:1000,idleTimeoutMs:15})).rejects.toMatchObject({status:408}); expect(cancel).toHaveBeenCalledOnce()
  const controller=new AbortController(); const pending=readBoundedBody(request(new ReadableStream(),{},controller.signal),{maxBytes:100}); controller.abort(); await expect(pending).rejects.toMatchObject({name:'AbortError'})
 })
 it('JSON limit is checked before parsing and keeps 413 status', async () => {
  await expect(parseJsonBody(new Request('http://localhost/test',{method:'POST',body:JSON.stringify({text:'x'.repeat(66000)})}),z.object({text:z.string()}))).rejects.toMatchObject({status:413})
 })
})
