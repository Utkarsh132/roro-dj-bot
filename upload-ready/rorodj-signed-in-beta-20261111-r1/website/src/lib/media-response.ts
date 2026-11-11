import 'server-only'
import { notFound } from './errors'
import { sanitiseFilename, type StorageDriver } from './storage/types'

/** Single-byte ranges only. Multiple ranges are refused instead of buffered. */
export function byteRange(value: string | null, size: number): { start: number; end: number } | null | 'invalid' {
  if (!value) return null
  const match = /^bytes=(\d*)-(\d*)$/.exec(value.trim())
  if (!match || (!match[1] && !match[2]) || size <= 0) return 'invalid'
  const first = match[1] ? Number(match[1]) : null
  const last = match[2] ? Number(match[2]) : null
  if ((first !== null && !Number.isSafeInteger(first)) || (last !== null && !Number.isSafeInteger(last))) return 'invalid'
  if (first === null) {
    if (!last || last < 0) return 'invalid'
    return { start: Math.max(0, size - last), end: size - 1 }
  }
  if (first >= size || (last !== null && last < first)) return 'invalid'
  return { start: first, end: Math.min(last ?? size - 1, size - 1) }
}

export async function mediaResponse(request: Request, input: {
  driver: StorageDriver
  key: string
  mimeType: string
  sha256?: string
  filename?: string | null
  download?: boolean
  /** Re-check private authority during long transfers, without buffering bytes. */
  authorize?: () => Promise<void>
}): Promise<Response> {
  const stat = await input.driver.stat(input.key)
  if (!stat) throw notFound('That file is no longer available.')
  const etag = input.sha256 ? `"${input.sha256}"` : undefined
  const ifRange = request.headers.get('if-range')
  const range = byteRange(ifRange && ifRange !== etag ? null : request.headers.get('range'), stat.byteSize)
  const headers = new Headers({
    'Content-Type': input.mimeType || stat.contentType || 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    // User-controlled text/HTML files must not gain same-origin script rights.
    'Content-Security-Policy': "sandbox; script-src 'none'; object-src 'none'; base-uri 'none'",
    'Content-Disposition': `${input.download ? 'attachment' : 'inline'}; filename="${sanitiseFilename(input.filename)}"`,
    Vary: 'Cookie',
  })
  if (etag) headers.set('ETag', etag)
  if (range === 'invalid') {
    headers.set('Content-Range', `bytes */${stat.byteSize}`)
    return new Response(null, { status: 416, headers })
  }
  const size = range ? range.end - range.start + 1 : stat.byteSize
  headers.set('Content-Length', String(size))
  if (range) headers.set('Content-Range', `bytes ${range.start}-${range.end}/${stat.byteSize}`)
  if (request.method === 'HEAD') return new Response(null, { status: range ? 206 : 200, headers })
  await input.authorize?.()
  const source = await input.driver.openRead(input.key, { range: range ?? undefined, signal: request.signal })
  if (!input.authorize) return new Response(source, { status: range ? 206 : 200, headers })
  const reader = source.getReader()
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        request.signal.throwIfAborted()
        await input.authorize!()
        const chunk = await reader.read()
        if (chunk.done) controller.close()
        else controller.enqueue(chunk.value)
      } catch (error) {
        await reader.cancel(error).catch(() => undefined)
        controller.error(error)
      }
    },
    cancel(reason) { return reader.cancel(reason) },
  }, { highWaterMark: 1 })
  return new Response(body, { status: range ? 206 : 200, headers })
}
