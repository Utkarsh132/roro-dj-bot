/**
 * Storage driver contract, plus the key rules every driver enforces.
 *
 * Deliberately free of any Prisma, Next or env import so the interface and the
 * key guards can be referenced from anywhere — including tests — without
 * dragging server-only modules in. Domain models never store URLs: they store
 * an `Asset` id, and the bytes are reached through a driver.
 */

import { badRequest } from '../errors'

export type StorageDriverName = 's3' | 'local'

export interface PutOptions {
  /** Content type recorded with the object. Must already be validated. */
  contentType?: string
  /** `max-age` policy for public objects. Private objects should stay no-store. */
  cacheControl?: string
  /** Filename offered to the browser on download. */
  downloadFilename?: string
  /** Small, non-sensitive key/value pairs stored alongside the object. */
  metadata?: Record<string, string>
}

export interface PutResult {
  key: string
  bucket: string
  byteSize: number
  /** SHA-256 of the stored bytes, hex encoded. */
  sha256: string
}

export interface StatResult {
  key: string
  bucket: string
  byteSize: number
  contentType: string | null
  lastModified: Date | null
}

export interface SignedUrlOptions {
  /** Clamped by the driver; short lifetimes are the point of a signed URL. */
  expiresInSeconds?: number
  /** Sets `Content-Disposition: attachment; filename=…` on the response. */
  downloadFilename?: string
}

export interface SignedUploadOptions extends SignedUrlOptions {
  contentType?: string
  /** Advisory maximum the caller intends to upload, in bytes. */
  maxByteSize?: number
}

export interface StorageDriver {
  readonly name: StorageDriverName
  readonly bucket: string

  put(key: string, body: Buffer | Uint8Array, options?: PutOptions): Promise<PutResult>
  /** Optional for older test adapters; production drivers stream large inputs. */
  putStream?(key: string, body: ReadableStream<Uint8Array>, options: PutOptions & { byteSize: number; signal?: AbortSignal }): Promise<PutResult>
  get(key: string): Promise<Buffer>
  /** Backpressured bytes; inclusive range, closed on request cancellation. */
  openRead(key: string, options?: { range?: { start: number; end: number }; signal?: AbortSignal }): Promise<ReadableStream<Uint8Array>>
  delete(key: string): Promise<void>
  exists(key: string): Promise<boolean>
  /** Null when the object is absent, so callers never branch on an error type. */
  stat(key: string): Promise<StatResult | null>
  signedDownloadUrl(key: string, options?: SignedUrlOptions): Promise<string>
  signedUploadUrl(key: string, options?: SignedUploadOptions): Promise<string>
}

/** Lower bound stops a "signed" URL from being effectively permanent. */
export const MIN_SIGNED_URL_SECONDS = 30
export const MAX_SIGNED_URL_SECONDS = 60 * 60
export const DEFAULT_SIGNED_URL_SECONDS = 300

export function clampSignedUrlSeconds(seconds: number | undefined): number {
  if (!Number.isFinite(seconds ?? NaN)) return DEFAULT_SIGNED_URL_SECONDS
  return Math.min(MAX_SIGNED_URL_SECONDS, Math.max(MIN_SIGNED_URL_SECONDS, Math.floor(seconds as number)))
}

// ---------------------------------------------------------------------------
// Key rules
// ---------------------------------------------------------------------------

/** Longest filename fragment kept in a key. Long enough to stay recognisable. */
export const MAX_FILENAME_LENGTH = 80
export const MAX_STORAGE_KEY_LENGTH = 512

/**
 * A key is a flat, opaque path built by `storageKeyFor`. Anything outside this
 * grammar — traversal, absolute paths, backslashes, NUL, whitespace — is
 * rejected before it can reach a filesystem or an S3 request.
 */
const KEY_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

/**
 * Validate a storage key. Every driver calls this on every operation, so a key
 * that reached the database through some other path still cannot escape the
 * bucket root.
 */
export function assertSafeStorageKey(key: unknown): asserts key is string {
  if (typeof key !== 'string' || key.length === 0) {
    throw badRequest('Invalid storage key.', { key })
  }
  if (key.length > MAX_STORAGE_KEY_LENGTH) {
    throw badRequest('Invalid storage key.', { reason: 'too long' })
  }
  if (key.includes('\0')) {
    throw badRequest('Invalid storage key.', { reason: 'NUL byte' })
  }
  // Reject before splitting: a leading slash is an absolute path and a
  // backslash is a separator on the platforms we may one day run on.
  if (key.startsWith('/') || key.includes('\\') || key.includes('//')) {
    throw badRequest('Invalid storage key.', { reason: 'path separator' })
  }
  const segments = key.split('/')
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..' || !KEY_SEGMENT.test(segment)) {
      throw badRequest('Invalid storage key.', { reason: 'illegal segment', segment })
    }
  }
}

/**
 * Reduce a client-supplied filename to something safe to embed in a key.
 *
 * The result is never used as the sole identity of an object — `storageKeyFor`
 * always prefixes a random component — so this only has to be safe, not unique.
 * Genuinely hostile input (traversal, absolute paths, NUL) is rejected rather
 * than quietly rewritten, because it never occurs in an honest upload.
 */
export function sanitiseFilename(filename: string | null | undefined): string {
  if (filename === null || filename === undefined || filename === '') return 'file'
  if (typeof filename !== 'string') throw badRequest('Invalid filename.')
  if (filename.includes('\0')) throw badRequest('Invalid filename.', { reason: 'NUL byte' })
  if (filename.length > 1024) throw badRequest('Invalid filename.', { reason: 'too long' })

  // NFKC first: otherwise a full-width solidus or a decomposed dot could slip
  // past the traversal checks below and re-compose later.
  const normalised = filename.normalize('NFKC')
  if (normalised.includes('\0')) throw badRequest('Invalid filename.', { reason: 'NUL byte' })

  const parts = normalised.split(/[/\\]/)
  if (parts.some((part) => part === '..')) {
    throw badRequest('Invalid filename.', { reason: 'path traversal' })
  }
  if (normalised.startsWith('/') || normalised.startsWith('\\') || /^[A-Za-z]:/.test(normalised)) {
    throw badRequest('Invalid filename.', { reason: 'absolute path' })
  }

  const base = parts[parts.length - 1] ?? ''
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/\.{2,}/g, '.')
    // Separators that ended up hugging the extension dot are noise from
    // stripping punctuation, e.g. "drums (final) [v2].mp3" -> "drums-final-v2-.mp3".
    .replace(/-+\./g, '.')
    .replace(/\.-+/g, '.')
    .replace(/^[.\-]+/, '')
    .replace(/[.\-]+$/, '')

  if (cleaned === '') return 'file'

  const dot = cleaned.lastIndexOf('.')
  const stem = dot > 0 ? cleaned.slice(0, dot) : cleaned
  const ext = dot > 0 ? cleaned.slice(dot + 1).toLowerCase().slice(0, 12) : ''
  const trimmedStem = stem.slice(0, MAX_FILENAME_LENGTH) || 'file'
  return ext ? `${trimmedStem}.${ext}` : trimmedStem
}
