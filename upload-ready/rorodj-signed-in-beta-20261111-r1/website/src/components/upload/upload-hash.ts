import { Sha256Js } from '@smithy/core/checksum'

export const UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024
export interface UploadHash { sha256: string; partHashes: string[]; byteSize: number }
const hex = (value: Uint8Array) => Array.from(value, byte => byte.toString(16).padStart(2, '0')).join('')

/** Read at most one chunk; the browser worker keeps hashing off the UI thread. */
export async function hashUploadBlob(file: Blob, progress: (percent: number) => void = () => {}, signal?: AbortSignal): Promise<UploadHash> {
  if (!file.size || file.size > 1024 * 1024 * 1024) throw new Error('Choose a file between 1 byte and 1 GB.')
  const whole = new Sha256Js()
  const partHashes: string[] = []
  for (let offset = 0; offset < file.size; offset += UPLOAD_CHUNK_BYTES) {
    signal?.throwIfAborted()
    const bytes = new Uint8Array(await file.slice(offset, Math.min(offset + UPLOAD_CHUNK_BYTES, file.size)).arrayBuffer())
    signal?.throwIfAborted()
    whole.update(bytes)
    const part = new Sha256Js(); part.update(bytes)
    partHashes.push(hex(await part.digest()))
    progress(Math.min(100, (offset + bytes.length) / file.size * 100))
  }
  signal?.throwIfAborted()
  return { sha256: hex(await whole.digest()), partHashes, byteSize: file.size }
}
