import 'server-only'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { Readable } from 'node:stream'
import path from 'node:path'
import { hmac, safeEqual } from '../crypto'
import { getEnv } from '../env'
import { forbidden, internal, notFound } from '../errors'
import { storageInput } from './stream-input'
import {
  assertSafeStorageKey,
  clampSignedUrlSeconds,
  type PutOptions,
  type PutResult,
  type SignedUploadOptions,
  type SignedUrlOptions,
  type StatResult,
  type StorageDriver,
} from './types'

/**
 * Filesystem storage driver.
 *
 * Used when no object store is configured — CI, and a first-run local setup
 * without Docker. It is a peer of the S3 driver rather than a toy: keys are
 * validated identically, and "signed URLs" are HMAC-signed links to the app's
 * own file route, so the local path exercises the same grant-then-sign flow as
 * production instead of handing out permanent public paths.
 */

export const LOCAL_DOWNLOAD_PATH = '/api/storage/download'
export const LOCAL_UPLOAD_PATH = '/api/storage/upload'

/** Directory holding content-type sidecars, kept out of the key namespace. */
const META_DIR = '.meta'

export type LocalSignatureOperation = 'download' | 'upload'

function signaturePayload(bucket: string, key: string, expiresAt: number): string {
  return `${bucket}\n${key}\n${expiresAt}`
}

export function signLocalStorageUrl(
  operation: LocalSignatureOperation,
  bucket: string,
  key: string,
  expiresAt: number,
): string {
  return hmac(`storage-local-${operation}`, signaturePayload(bucket, key, expiresAt))
}

/**
 * Verify a local signed URL. Route handlers serving `/api/storage/*` must call
 * this before touching the filesystem — the signature is what stands in for S3's
 * request signing, and an expired link must fail closed.
 */
export function verifyLocalStorageSignature(input: {
  operation: LocalSignatureOperation
  bucket: string
  key: string
  expiresAt: number
  signature: string
  now?: Date
}): boolean {
  const { operation, bucket, key, expiresAt, signature } = input
  if (!Number.isFinite(expiresAt)) return false
  const now = input.now ?? new Date()
  if (expiresAt * 1000 <= now.getTime()) return false
  try {
    assertSafeStorageKey(key)
  } catch {
    return false
  }
  return safeEqual(signature, signLocalStorageUrl(operation, bucket, key, expiresAt))
}

export interface LocalDriverOptions {
  /** Defaults to `env.storage.localDir`. */
  root?: string
  /** Defaults to `env.storage.bucket`. */
  bucket?: string
  /** Defaults to `env.appUrl`; signed URLs are absolute against it. */
  baseUrl?: string
}

export class LocalStorageDriver implements StorageDriver {
  readonly name = 'local' as const
  readonly bucket: string
  private readonly root: string
  private readonly baseUrl: string

  constructor(options: LocalDriverOptions = {}) {
    const env = getEnv()
    this.root = path.resolve(options.root ?? env.storage.localDir)
    this.bucket = options.bucket ?? env.storage.bucket
    this.baseUrl = (options.baseUrl ?? env.appUrl).replace(/\/+$/, '')
  }

  /** Absolute path for a key, proven to stay inside the bucket root. */
  private resolve(key: string, kind: 'object' | 'meta' = 'object'): string {
    assertSafeStorageKey(key)
    const base =
      kind === 'object' ? path.join(this.root, this.bucket) : path.join(this.root, META_DIR, this.bucket)
    const full = path.resolve(base, kind === 'object' ? key : `${key}.json`)
    // Belt and braces: the key grammar already excludes traversal, but a bug in
    // that grammar must not become a filesystem escape.
    if (full !== base && !full.startsWith(base + path.sep)) {
      throw forbidden('Invalid storage key.', { key })
    }
    return full
  }

  async put(key: string, body: Buffer | Uint8Array, options: PutOptions = {}): Promise<PutResult> {
    const bytes = Buffer.isBuffer(body) ? body : Buffer.from(body)
    const target = this.resolve(key)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, bytes)

    const metaTarget = this.resolve(key, 'meta')
    await mkdir(path.dirname(metaTarget), { recursive: true })
    await writeFile(
      metaTarget,
      JSON.stringify({
        contentType: options.contentType ?? 'application/octet-stream',
        cacheControl: options.cacheControl ?? null,
        downloadFilename: options.downloadFilename ?? null,
        metadata: options.metadata ?? {},
      }),
    )

    return {
      key,
      bucket: this.bucket,
      byteSize: bytes.byteLength,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    }
  }

  async putStream(key: string, body: ReadableStream<Uint8Array>, options: PutOptions & { byteSize: number; signal?: AbortSignal }): Promise<PutResult> {
    const target = this.resolve(key)
    const temporary = `${target}.${randomUUID()}.partial`
    const input = storageInput(body, options.byteSize, options.signal)
    await mkdir(path.dirname(target), { recursive: true })
    const file = await open(temporary, 'wx', 0o600)
    let published = false
    try {
      for await (const chunk of input.chunks()) {
        let offset = 0
        while (offset < chunk.byteLength) {
          options.signal?.throwIfAborted()
          const { bytesWritten } = await file.write(chunk, offset, chunk.byteLength - offset)
          if (!bytesWritten) throw internal('Could not store the uploaded file.')
          offset += bytesWritten
        }
      }
      const result = input.result()
      await file.sync()
      await file.close()
      options.signal?.throwIfAborted()
      await rename(temporary, target)
      published = true
      const meta = this.resolve(key, 'meta')
      await mkdir(path.dirname(meta), { recursive: true })
      await writeFile(meta, JSON.stringify({ contentType: options.contentType ?? 'application/octet-stream', cacheControl: options.cacheControl ?? null, downloadFilename: options.downloadFilename ?? null, metadata: options.metadata ?? {} }), { mode: 0o600 })
      return { key, bucket: this.bucket, ...result }
    } catch (error) {
      await file.close().catch(() => undefined)
      await rm(temporary, { force: true })
      if (published) await this.delete(key).catch(() => undefined)
      throw error
    }
  }

  async get(key: string): Promise<Buffer> {
    const target = this.resolve(key)
    try {
      return await readFile(target)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw notFound('That file is no longer available.', { key })
      }
      throw internal('Could not read the stored file.', error)
    }
  }

  async delete(key: string): Promise<void> {
    await rm(this.resolve(key), { force: true })
    await rm(this.resolve(key, 'meta'), { force: true })
  }

  async openRead(key: string, options: { range?: { start: number; end: number }; signal?: AbortSignal } = {}): Promise<ReadableStream<Uint8Array>> {
    const target = this.resolve(key)
    options.signal?.throwIfAborted()
    try {
      const file = await open(target, 'r')
      const stream = file.createReadStream({
        ...options.range,
        signal: options.signal,
        highWaterMark: 64 * 1024,
        autoClose: true,
      })
      return Readable.toWeb(stream) as ReadableStream<Uint8Array>
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw notFound('That file is no longer available.')
      throw internal('Could not read the stored file.', error)
    }
  }

  async exists(key: string): Promise<boolean> {
    return (await this.stat(key)) !== null
  }

  async stat(key: string): Promise<StatResult | null> {
    const target = this.resolve(key)
    try {
      const stats = await stat(target)
      if (!stats.isFile()) return null
      let contentType: string | null = null
      try {
        const raw = await readFile(this.resolve(key, 'meta'), 'utf8')
        const parsed = JSON.parse(raw) as { contentType?: string }
        contentType = parsed.contentType ?? null
      } catch {
        // A missing sidecar is not an error: the object is still readable.
      }
      return {
        key,
        bucket: this.bucket,
        byteSize: stats.size,
        contentType,
        lastModified: stats.mtime,
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw internal('Could not stat the stored file.', error)
    }
  }

  async signedDownloadUrl(key: string, options: SignedUrlOptions = {}): Promise<string> {
    return this.sign('download', LOCAL_DOWNLOAD_PATH, key, options, options.downloadFilename)
  }

  async signedUploadUrl(key: string, options: SignedUploadOptions = {}): Promise<string> {
    return this.sign('upload', LOCAL_UPLOAD_PATH, key, options)
  }

  private sign(
    operation: LocalSignatureOperation,
    routePath: string,
    key: string,
    options: SignedUrlOptions,
    downloadFilename?: string,
  ): string {
    assertSafeStorageKey(key)
    const ttl = clampSignedUrlSeconds(options.expiresInSeconds)
    const expiresAt = Math.floor(Date.now() / 1000) + ttl
    const url = new URL(`${this.baseUrl}${routePath}`)
    url.searchParams.set('bucket', this.bucket)
    url.searchParams.set('key', key)
    url.searchParams.set('expires', String(expiresAt))
    url.searchParams.set('signature', signLocalStorageUrl(operation, this.bucket, key, expiresAt))
    if (downloadFilename) url.searchParams.set('filename', downloadFilename)
    return url.toString()
  }
}

export function createLocalDriver(options?: LocalDriverOptions): LocalStorageDriver {
  return new LocalStorageDriver(options)
}
