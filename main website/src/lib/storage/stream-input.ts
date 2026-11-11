import { createHash } from 'node:crypto'
import { badRequest } from '../errors'

/** A bounded, backpressured source shared by filesystem and S3 writers.
 * Exact size and SHA are established by consuming the original bytes. */
export function storageInput(body: ReadableStream<Uint8Array>, byteSize: number, signal?: AbortSignal) {
  if (!Number.isSafeInteger(byteSize) || byteSize <= 0) throw badRequest('Invalid upload size.')
  let size = 0
  const digest = createHash('sha256')
  let finished = false
  async function* chunks() {
    signal?.throwIfAborted()
    const reader = body.getReader()
    const onAbort = () => { void reader.cancel(signal?.reason).catch(() => undefined) }
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      for (;;) {
        signal?.throwIfAborted()
        const result = await reader.read()
        signal?.throwIfAborted()
        if (result.done) break
        size += result.value.byteLength
        if (size > byteSize) throw badRequest('The upload size does not match the declared file.')
        digest.update(result.value)
        // Avoid copying large chunks while keeping downstream writes bounded.
        for (let i = 0; i < result.value.byteLength; i += 65536) yield result.value.subarray(i, i + 65536)
      }
      if (size !== byteSize) throw badRequest('The upload was incomplete. Please retry.')
      finished = true
    } finally {
      signal?.removeEventListener('abort', onAbort)
      if (!finished) void reader.cancel().catch(() => undefined)
      reader.releaseLock()
    }
  }
  return { chunks, result: () => {
    if (!finished) throw badRequest('The upload was incomplete. Please retry.')
    return { byteSize: size, sha256: digest.digest('hex') }
  } }
}
