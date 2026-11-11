import { AppError, badRequest } from './errors'

export interface BodyBounds { maxBytes: number; deadlineMs?: number; idleTimeoutMs?: number }

/** Exact wire bytes, checked before JSON/webhook/multipart parsing. */
export async function readBoundedBody(request: Request, bounds: BodyBounds): Promise<Uint8Array> {
  const length = request.headers.get('content-length')
  if (length && (!/^\d+$/.test(length) || !Number.isSafeInteger(Number(length)))) throw badRequest('Invalid request size.')
  if (length && Number(length) > bounds.maxBytes) throw new AppError('PAYLOAD_TOO_LARGE', 'The request is larger than the limit.')
  request.signal.throwIfAborted()
  if (!request.body) return new Uint8Array()
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  const endsAt = Date.now() + (bounds.deadlineMs ?? 15000)
  try {
    for (;;) {
      if (Date.now() >= endsAt) throw new AppError('REQUEST_TIMEOUT', 'The request took too long. Please retry.')
      let timer: ReturnType<typeof setTimeout> | undefined
      let abort: (() => void) | undefined
      const interruption = new Promise<never>((_, reject) => {
        const remaining = Math.min(endsAt - Date.now(), bounds.idleTimeoutMs ?? bounds.deadlineMs ?? 15000)
        timer = setTimeout(() => reject(new AppError('REQUEST_TIMEOUT', 'The request took too long. Please retry.')), Math.max(0, remaining))
        abort = () => reject(request.signal.reason ?? new DOMException('Aborted', 'AbortError'))
        request.signal.addEventListener('abort', abort, { once: true })
      })
      try {
        request.signal.throwIfAborted()
        const result = await Promise.race([reader.read(), interruption])
        if (result.done) break
        size += result.value.byteLength
        if (size > bounds.maxBytes) throw new AppError('PAYLOAD_TOO_LARGE', 'The request is larger than the limit.')
        chunks.push(result.value)
      } finally {
        if (timer) clearTimeout(timer)
        if (abort) request.signal.removeEventListener('abort', abort)
      }
    }
    request.signal.throwIfAborted()
    return Buffer.concat(chunks, size)
  } catch (error) {
    void reader.cancel(error).catch(() => undefined)
    throw error
  } finally { reader.releaseLock() }
}

export async function readBoundedText(request: Request, bounds: BodyBounds): Promise<string> {
  const bytes = await readBoundedBody(request, bounds)
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) }
  catch { throw badRequest('The request must contain valid UTF-8 text.') }
}
