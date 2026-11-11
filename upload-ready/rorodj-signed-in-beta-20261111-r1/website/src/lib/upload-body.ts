import 'server-only'
import { AppError, badRequest } from './errors'

export const RAW_UPLOAD_BOUNDS = { deadlineMs: 45 * 60_000, idleTimeoutMs: 30_000 } as const

/** Backpressured exact-size body. No file-sized accumulator or arrayBuffer.
 * Timers cover blocked reads; every exit cancels the underlying producer. */
export function boundedUploadBody(request: Pick<Request, 'body' | 'headers' | 'signal'>, expectedSize: number,
  bounds: { deadlineMs: number; idleTimeoutMs: number } = RAW_UPLOAD_BOUNDS): ReadableStream<Uint8Array> {
  if (!request.body) throw badRequest('Attach a file.')
  const length = request.headers.get('content-length')
  if (length && (!/^\d+$/.test(length) || Number(length) !== expectedSize)) throw badRequest('The upload size does not match the file.')
  request.signal.throwIfAborted()
  const reader = request.body.getReader()
  const endsAt = Date.now() + bounds.deadlineMs
  let size = 0; let finished = false
  let abort: (() => void) | undefined
  let controller: ReadableStreamDefaultController<Uint8Array>
  const cleanup = (error?: unknown) => {
    if (finished) return
    finished = true
    if (abort) request.signal.removeEventListener('abort', abort)
    if (error !== undefined) { void reader.cancel(error).catch(() => undefined); try { controller.error(error) } catch { /* closed */ } }
    try { reader.releaseLock() } catch { /* pending read completes after cancel */ }
  }
  return new ReadableStream<Uint8Array>({
    start(c) {
      controller = c
      abort = () => cleanup(request.signal.reason ?? new DOMException('Aborted', 'AbortError'))
      request.signal.addEventListener('abort', abort, { once: true })
    },
    async pull(c) {
      if (finished) return
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        request.signal.throwIfAborted()
        const timeout = Math.min(bounds.idleTimeoutMs, endsAt - Date.now())
        if (timeout <= 0) throw new AppError('REQUEST_TIMEOUT', 'The upload took too long. Please retry.')
        const interrupted = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new AppError('REQUEST_TIMEOUT', 'The upload stopped making progress. Please retry.')), timeout)
        })
        const chunk = await Promise.race([reader.read(), interrupted])
        if (finished) return
        if (chunk.done) {
          if (size !== expectedSize) throw badRequest('The upload ended before the complete file arrived.')
          c.close(); cleanup(); return
        }
        size += chunk.value.byteLength
        if (size > expectedSize) throw new AppError('PAYLOAD_TOO_LARGE', 'The upload is larger than the declared file.')
        c.enqueue(chunk.value)
      } catch (error) { cleanup(error) }
      finally { if (timer) clearTimeout(timer) }
    },
    cancel(reason) { cleanup(reason ?? new DOMException('Cancelled', 'AbortError')) },
  }, { highWaterMark: 0 })
}

/** Peek only a short header, forwarding the original chunk unchanged. */
export async function peekUploadBody(body: ReadableStream<Uint8Array>): Promise<{ prefix: Buffer; body: ReadableStream<Uint8Array> }> {
  const reader = body.getReader()
  const pending: Uint8Array[] = []
  const prefixes: Uint8Array[] = []
  let count = 0
  try {
  while (count < 4_096) {
    const next = await reader.read()
    if (next.done) break
    if (!next.value.byteLength) continue
    pending.push(next.value)
    const portion = next.value.subarray(0, 4_096 - count)
    prefixes.push(portion)
    count += portion.byteLength
  }
  } catch (error) {
    void reader.cancel(error).catch(() => undefined)
    try { reader.releaseLock() } catch { /* cancelled */ }
    throw error
  }
  if (!count) { reader.releaseLock(); throw badRequest('That upload is empty.') }
  const prefix = Buffer.concat(prefixes, count)
  return { prefix, body: new ReadableStream<Uint8Array>({
    async pull(controller) {
      const first = pending.shift()
      if (first) { controller.enqueue(first); return }
      try { const next = await reader.read(); if (next.done) { controller.close(); reader.releaseLock() } else controller.enqueue(next.value) }
      catch (error) { controller.error(error); try { reader.releaseLock() } catch { /* cancelled */ } }
    },
    cancel(reason) { return reader.cancel(reason).finally(() => { try { reader.releaseLock() } catch { /* cancelled */ } }) },
  }, { highWaterMark: 0 }) }
}
