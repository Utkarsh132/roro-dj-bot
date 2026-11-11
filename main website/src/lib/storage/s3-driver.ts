import 'server-only'
import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { getEnv } from '../env'
import { internal, notFound } from '../errors'
import { storageInput } from './stream-input'
import {
  assertSafeStorageKey,
  clampSignedUrlSeconds,
  sanitiseFilename,
  type PutOptions,
  type PutResult,
  type SignedUploadOptions,
  type SignedUrlOptions,
  type StatResult,
  type StorageDriver,
} from './types'

/**
 * S3-compatible storage driver.
 *
 * Configured for MinIO by default (custom endpoint, path-style addressing) and
 * unchanged against AWS S3 or any other compatible store — only env differs.
 * The bucket is never public: reads go through presigned URLs whose lifetime is
 * clamped by `clampSignedUrlSeconds`, so a leaked link dies quickly and the
 * `DownloadGrant` row remains the real authority.
 */

export interface S3DriverOptions {
  bucket?: string
  client?: S3Client
}

/** `attachment` filenames are attacker-influenced, so the header is built from
 * a sanitised value and never from the raw upload name. */
function contentDisposition(filename: string | undefined): string | undefined {
  if (!filename) return undefined
  return `attachment; filename="${sanitiseFilename(filename)}"`
}

function isNotFound(error: unknown): boolean {
  const err = error as { name?: string; $metadata?: { httpStatusCode?: number } }
  return err?.name === 'NotFound' || err?.name === 'NoSuchKey' || err?.$metadata?.httpStatusCode === 404
}

export function createS3Client(): S3Client {
  const { s3 } = getEnv().storage
  return new S3Client({
    region: s3.region,
    endpoint: s3.endpoint,
    // MinIO serves buckets as path segments; virtual-host addressing would
    // resolve to a hostname that does not exist in development.
    forcePathStyle: s3.forcePathStyle,
    credentials:
      s3.accessKeyId && s3.secretAccessKey
        ? { accessKeyId: s3.accessKeyId, secretAccessKey: s3.secretAccessKey }
        : undefined,
  })
}

export class S3StorageDriver implements StorageDriver {
  readonly name = 's3' as const
  readonly bucket: string
  private readonly client: S3Client

  constructor(options: S3DriverOptions = {}) {
    this.bucket = options.bucket ?? getEnv().storage.bucket
    this.client = options.client ?? createS3Client()
  }

  async put(key: string, body: Buffer | Uint8Array, options: PutOptions = {}): Promise<PutResult> {
    assertSafeStorageKey(key)
    const bytes = Buffer.isBuffer(body) ? body : Buffer.from(body)
    try {
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Body: bytes,
          ContentLength: bytes.byteLength,
          ContentType: options.contentType ?? 'application/octet-stream',
          CacheControl: options.cacheControl,
          ContentDisposition: contentDisposition(options.downloadFilename),
          Metadata: options.metadata,
        }),
      )
    } catch (error) {
      throw internal('Could not store the uploaded file.', error)
    }
    return {
      key,
      bucket: this.bucket,
      byteSize: bytes.byteLength,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    }
  }

  async putStream(key: string, body: ReadableStream<Uint8Array>, options: PutOptions & { byteSize: number; signal?: AbortSignal }): Promise<PutResult> {
    assertSafeStorageKey(key)
    const input = storageInput(body, options.byteSize, options.signal)
    const source = Readable.from(input.chunks(), { highWaterMark: 65536, objectMode: false })
    try {
      await this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: source, ContentLength: options.byteSize,
        ContentType: options.contentType ?? 'application/octet-stream', CacheControl: options.cacheControl,
        ContentDisposition: contentDisposition(options.downloadFilename), Metadata: options.metadata }), { abortSignal: options.signal })
      options.signal?.throwIfAborted()
      return { key, bucket: this.bucket, ...input.result() }
    } catch (error) {
      source.destroy()
      // The key is newly reserved and no READY row exists yet. A response lost
      // after a successful PUT must not leave an unreferenced object.
      await this.delete(key).catch(() => undefined)
      if (options.signal?.aborted) throw options.signal.reason
      throw internal('Could not store the uploaded file.', error)
    } finally { source.destroy() }
  }

  async get(key: string): Promise<Buffer> {
    assertSafeStorageKey(key)
    try {
      const response = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }))
      if (!response.Body) throw notFound('That file is no longer available.', { key })
      return Buffer.from(await response.Body.transformToByteArray())
    } catch (error) {
      if (isNotFound(error)) throw notFound('That file is no longer available.', { key })
      throw internal('Could not read the stored file.', error)
    }
  }

  async delete(key: string): Promise<void> {
    assertSafeStorageKey(key)
    try {
      await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }))
    } catch (error) {
      if (isNotFound(error)) return
      throw internal('Could not delete the stored file.', error)
    }
  }

  async openRead(key: string, options: { range?: { start: number; end: number }; signal?: AbortSignal } = {}): Promise<ReadableStream<Uint8Array>> {
    assertSafeStorageKey(key)
    options.signal?.throwIfAborted()
    try {
      const response = await this.client.send(new GetObjectCommand({
        Bucket: this.bucket, Key: key,
        ...(options.range ? { Range: `bytes=${options.range.start}-${options.range.end}` } : {}),
      }), { abortSignal: options.signal })
      if (!response.Body) throw notFound('That file is no longer available.')
      return response.Body.transformToWebStream() as ReadableStream<Uint8Array>
    } catch (error) {
      if (options.signal?.aborted) throw error
      if (isNotFound(error)) throw notFound('That file is no longer available.')
      throw internal('Could not read the stored file.', error)
    }
  }

  async exists(key: string): Promise<boolean> {
    return (await this.stat(key)) !== null
  }

  async stat(key: string): Promise<StatResult | null> {
    assertSafeStorageKey(key)
    try {
      const head = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }))
      return {
        key,
        bucket: this.bucket,
        byteSize: head.ContentLength ?? 0,
        contentType: head.ContentType ?? null,
        lastModified: head.LastModified ?? null,
      }
    } catch (error) {
      if (isNotFound(error)) return null
      throw internal('Could not stat the stored file.', error)
    }
  }

  async signedDownloadUrl(key: string, options: SignedUrlOptions = {}): Promise<string> {
    assertSafeStorageKey(key)
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ResponseContentDisposition: contentDisposition(options.downloadFilename),
    })
    try {
      return await getSignedUrl(this.client, command, {
        expiresIn: clampSignedUrlSeconds(options.expiresInSeconds),
      })
    } catch (error) {
      throw internal('Could not prepare a download link.', error)
    }
  }

  async signedUploadUrl(key: string, options: SignedUploadOptions = {}): Promise<string> {
    assertSafeStorageKey(key)
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ContentType: options.contentType ?? 'application/octet-stream',
      ContentLength: options.maxByteSize,
    })
    try {
      return await getSignedUrl(this.client, command, {
        expiresIn: clampSignedUrlSeconds(options.expiresInSeconds),
      })
    } catch (error) {
      throw internal('Could not prepare an upload link.', error)
    }
  }
}

export function createS3Driver(options?: S3DriverOptions): S3StorageDriver {
  return new S3StorageDriver(options)
}
