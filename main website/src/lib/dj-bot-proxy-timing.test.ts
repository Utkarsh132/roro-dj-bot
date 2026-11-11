import { afterEach, describe, expect, it, vi } from 'vitest'
import { relayDjRequest, type DJWebsiteAccess } from './dj-bot-proxy'

const origin = 'http://localhost:3000'
const requestId = '01234567-89ab-cdef-0123-456789abcdef'
const encoder = new TextEncoder()
function request(signal?: AbortSignal) {
  return new Request(origin + '/api/dj-bot/api/v1/chat/stream', { method: 'POST',
    headers: { origin, cookie: 'private-cookie-never-log', 'x-roro-request-id': 'caller-private-id' },
    body: '{"message":"private-user-prompt-never-log"}', signal })
}
function access(): DJWebsiteAccess {
  return { authenticate: async () => ({ userId: 'private-website-user', sessionId: 'private-session' }),
    assertCsrf: async () => {}, isActive: async () => true,
    secret: () => 'private-bridge-secret-at-least-thirty-two-characters' }
}
async function relay(source: ReadableStream<Uint8Array>, id: string | null = requestId) {
  return relayDjRequest(request(), ['api', 'v1', 'chat', 'stream'],
    vi.fn(async () => new Response(source, { headers: id ? { 'x-roro-request-id': id } : {} })), access())
}
function receipt(spy: { mock: { calls: unknown[][] } }) {
  expect(spy).toHaveBeenCalledTimes(1)
  const [serialized] = spy.mock.calls[0]
  expect(typeof serialized).toBe('string')
  const value = JSON.parse(serialized as string)
  expect(value.event).toBe('dj.proxy_stream_timing')
  expect(value.name).toBe('chat_stream')
  expect(JSON.stringify(value)).not.toMatch(/private-|caller-private-id|localhost|https?:|stack/)
  return value
}
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

describe('bounded private DJ proxy stream timing', () => {
  it('forwards incremental chunks before completion and logs exactly one terminal receipt', async () => {
    let now = 0
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    let source!: ReadableStreamDefaultController<Uint8Array>
    const response = await relay(new ReadableStream({ start(controller) { source = controller } }))
    const reader = response.body!.getReader()
    const first = encoder.encode('private-body-chunk-one')
    const second = encoder.encode('private-body-chunk-two')
    now = 5
    source.enqueue(first)
    expect((await reader.read()).value).toEqual(first)
    expect(info).not.toHaveBeenCalled()
    now = 20
    source.enqueue(second)
    expect((await reader.read()).value).toEqual(second)
    expect(info).not.toHaveBeenCalled()
    now = 35
    source.close()
    expect((await reader.read()).done).toBe(true)
    const event = receipt(info)
    expect(event).toMatchObject({ event: 'dj.proxy_stream_timing', name: 'chat_stream', outcome: 'closed', request_id: requestId,
      upstream_status: 200, first_upstream_chunk_ms: 5, first_forward_ms: 5,
      last_upstream_chunk_ms: 20, last_forward_ms: 20, max_read_to_forward_ms: 0, stream_total_ms: 35,
      upstream_chunks: 2, upstream_bytes: first.byteLength + second.byteLength,
      forwarded_chunks: 2, forwarded_bytes: first.byteLength + second.byteLength })
    expect(event.upstream_read_gaps).toEqual({ count: 2, units: first.byteLength + second.byteLength,
      first_ms: 5, last_ms: 20, max_gap_ms: 15, p95_gap_ms: 15, sampled_gaps: 1, dropped_gaps: 0,
      p95_exact: 1, observation_failures: 0 })
    expect(event.forward_enqueue_gaps).toEqual(event.upstream_read_gaps)
    expect(event.upstream_content).toMatchObject({ revisions: {}, incomplete_frames: 1, terminal_done: 0 })
    expect((await reader.read()).done).toBe(true)
    expect(info).toHaveBeenCalledTimes(1)
  })

  it.each(['a'.repeat(32), 'ABCDEFAB-CDEF-ABCD-EFAB-CDEFABCDEFAB'])('accepts only a bounded server correlation ID: %s', async id => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const response = await relay(new ReadableStream({ start(controller) { controller.close() } }), id)
    expect(await response.text()).toBe('')
    expect(receipt(info)).toMatchObject({ request_id: id, first_upstream_chunk_ms: null, first_forward_ms: null, upstream_chunks: 0, forwarded_bytes: 0 })
  })

  it.each([null, 'private-account-name', 'a'.repeat(500), 'a'.repeat(32) + ',private-id'])('omits absent or unsafe upstream IDs from the receipt: %s', async id => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const response = await relay(new ReadableStream({ start(controller) { controller.enqueue(encoder.encode('private-response')); controller.close() } }), id)
    await response.text()
    expect(response.headers.has('x-roro-request-id')).toBe(false)
    expect(receipt(info)).not.toHaveProperty('request_id')
  })

  it('records cancellation once without logging its reason or changing abort propagation', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const cancelled = vi.fn()
    let signal: AbortSignal | null | undefined
    const upstream = vi.fn(async (_url: URL | RequestInfo, init?: RequestInit) => {
      signal = init?.signal
      return new Response(new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(encoder.encode('private-first')); }, cancel: cancelled }),
        { headers: { 'x-roro-request-id': requestId } })
    })
    const response = await relayDjRequest(request(), ['api', 'v1', 'chat', 'stream'], upstream, access())
    const reader = response.body!.getReader()
    expect((await reader.read()).value).toEqual(encoder.encode('private-first'))
    await reader.cancel('private-cancellation-reason')
    expect(signal?.aborted).toBe(true)
    expect(cancelled).toHaveBeenCalled()
    expect(receipt(info)).toMatchObject({ outcome: 'cancelled', request_id: requestId, upstream_chunks: 1, forwarded_chunks: 1 })
  })

  it('records a transport error once without exposing provider details', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    let source!: ReadableStreamDefaultController<Uint8Array>
    const response = await relay(new ReadableStream({ start(controller) { source = controller } }))
    const reader = response.body!.getReader()
    source.enqueue(encoder.encode('private-first'))
    await reader.read()
    source.error(new Error('private-provider-stack'))
    await expect(reader.read()).rejects.toThrow('DJ Copilot request was interrupted.')
    expect(receipt(info)).toMatchObject({ outcome: 'error', upstream_chunks: 1, forwarded_chunks: 1 })
  })

  it('records a verification-outage terminal error and keeps typed recovery semantics', async () => {
    vi.useFakeTimers()
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    let unavailable = false
    const auth = access()
    auth.isActive = async () => { if (unavailable) throw new Error('private-database-stack'); return true }
    const upstream = vi.fn(async (_url: URL | RequestInfo, init?: RequestInit) => new Response(new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(encoder.encode('{"type":"progress"}\n'))
      init?.signal?.addEventListener('abort', () => controller.error(new Error('private-abort')), { once: true })
    } }), { headers: { 'x-roro-request-id': requestId } }))
    const response = await relayDjRequest(request(), ['api', 'v1', 'chat', 'stream'], upstream, auth)
    const reader = response.body!.getReader()
    await reader.read()
    unavailable = true
    await vi.advanceTimersByTimeAsync(1000)
    const frame = (await reader.read()).value!
    expect(JSON.parse(new TextDecoder().decode(frame))).toMatchObject({ type: 'error', code: 'auth_unavailable' })
    expect((await reader.read()).done).toBe(true)
    expect(receipt(info)).toMatchObject({ outcome: 'error', upstream_chunks: 1, forwarded_chunks: 2, forwarded_bytes: encoder.encode('{"type":"progress"}\n').byteLength + frame.byteLength })
  })

  it('keeps delivery successful if the diagnostic sink throws', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => { throw new Error('private-log-sink-error') })
    const response = await relay(new ReadableStream({ start(controller) { controller.enqueue(encoder.encode('unchanged')); controller.close() } }))
    expect(await response.text()).toBe('unchanged')
    expect(info).toHaveBeenCalledTimes(1)
  })

  it('distinguishes parsed delta arrival gaps from arbitrary transport chunks', async () => {
    let now = 0
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    let source!: ReadableStreamDefaultController<Uint8Array>
    const response = await relay(new ReadableStream({ start(controller) { source = controller } }))
    const reader = response.body!.getReader()
    const first = '{"type":"delta","text":"private-first","revision":0}'
    now = 5; source.enqueue(encoder.encode('{"type":"status","stage":"generating"}\n' + first.slice(0, 15)))
    await reader.read()
    now = 15; source.enqueue(encoder.encode(first.slice(15) + '\n'))
    await reader.read()
    now = 45; source.enqueue(encoder.encode('{"type":"delta","text":"private-second","revision":0}\n'))
    await reader.read()
    now = 50; source.close(); await reader.read()
    const event = receipt(info)
    expect(event.upstream_content.revisions['0']).toMatchObject({ count: 2, units: 27,
      first_ms: 15, last_ms: 45, max_gap_ms: 30, p95_gap_ms: 30 })
    expect(event.forwarded_content.revisions).toEqual(event.upstream_content.revisions)
    expect(event.upstream_read_gaps.count).toBe(3)
  })
})
