'use client'

import { uploadResumable } from './resumable-upload-client'
import { UPLOAD_CHUNK_BYTES } from './upload-hash'

/**
 * Browser-side multipart upload against `POST /api/assets/upload`.
 *
 * JSON mutations elsewhere in these flows go through `sendJson` from
 * `@/components/cart/cart-client`, which is the shared CSRF-aware fetch helper.
 * That helper serialises its body as JSON, so it cannot carry a `FormData`, and
 * it uses `fetch`, which has no upload-progress event. Both are requirements
 * here, so this file re-reads the same double-submit cookie by the same rule
 * rather than inventing a second scheme: the header and cookie names below are
 * the ones the API asserts, and nothing else about the contract changes.
 */

const CSRF_COOKIE = 'roro_csrf'
const CSRF_HEADER = 'x-roro-csrf'

function csrfToken(): string {
  for (const part of document.cookie.split(';')) {
    const raw = part.trim()
    const eq = raw.indexOf('=')
    if (eq > 0 && raw.slice(0, eq) === CSRF_COOKIE) return decodeURIComponent(raw.slice(eq + 1))
  }
  return ''
}

/** Asset purposes this UI is allowed to send. The API enum is wider. */
export type UploadPurpose = 'AUDIO_MASTER' | 'TRACK_ARTWORK' | 'SERVICE_IMAGE'

export type UploadVisibility = 'PUBLIC' | 'AUTHENTICATED' | 'PRIVATE' | 'RESTRICTED'

export interface UploadedAssetSummary {
  id: string
  purpose: string
  mimeType: string | null
  byteSize: number | null
  originalName: string | null
  durationSeconds: number | null
  status: string
}

interface UploadResponseBody {
  data?: { asset?: UploadedAssetSummary }
  asset?: UploadedAssetSummary
  error?: { code?: string; message?: string }
}

export interface UploadOptions {
  purpose: UploadPurpose
  visibility: UploadVisibility
  /** 0–100, or null while the total length is unknown. */
  onProgress?: (percent: number | null) => void
  signal?: AbortSignal
  onStage?: (stage: 'preparing' | 'uploading' | 'checking') => void
}

/**
 * Send one file and resolve with the asset the server recorded.
 *
 * The API validates by probing the bytes, so a renamed `.txt` is refused with a
 * specific message. That message is surfaced verbatim — rewriting it into
 * "upload failed" would hide the one fact the producer needs to fix it.
 */
export function uploadAsset(file: File, options: UploadOptions): Promise<UploadedAssetSummary> {
  const privateAudio = options.purpose === 'AUDIO_MASTER' && ['PRIVATE', 'RESTRICTED'].includes(options.visibility)
  if (privateAudio && file.size >= UPLOAD_CHUNK_BYTES) return uploadResumable(file, options)
  options.onStage?.('uploading')
  return new Promise((resolve, reject) => {
    const form = new FormData()
    form.append('file', file)
    form.append('purpose', options.purpose)
    form.append('visibility', options.visibility)

    if (options.signal?.aborted) { reject(new Error('Upload cancelled.')); return }
    const raw = options.purpose === 'AUDIO_MASTER' && ['PRIVATE', 'RESTRICTED'].includes(options.visibility)
    const query = new URLSearchParams({ purpose: options.purpose, visibility: options.visibility })
    const request = new XMLHttpRequest()
    request.open('POST', raw ? `/api/assets/stream?${query}` : '/api/assets/upload')
    if (raw) { request.setRequestHeader('x-roro-upload-name', encodeURIComponent(file.name)); request.setRequestHeader('x-roro-upload-size', String(file.size)); request.setRequestHeader('Content-Type', file.type || 'application/octet-stream') }
    request.timeout = 45 * 60_000
    request.setRequestHeader(CSRF_HEADER, csrfToken())

    request.upload.addEventListener('progress', (event) => {
      options.onProgress?.(event.lengthComputable ? (event.loaded / event.total) * 100 : null)
    })

    request.addEventListener('load', () => {
      let parsed: UploadResponseBody = {}
      try {
        parsed = JSON.parse(request.responseText) as UploadResponseBody
      } catch {
        // A non-JSON body (a proxy error page) leaves the status message below.
      }

      if (request.status >= 200 && request.status < 300) {
        const asset = parsed.data?.asset ?? parsed.asset
        if (!asset?.id) {
          reject(new Error('The upload succeeded but the server did not return an asset.'))
          return
        }
        options.onProgress?.(100)
        resolve(asset)
        return
      }

      reject(new Error(parsed.error?.message ?? `That upload did not work (${request.status}).`))
    })

    request.addEventListener('error', () => {
      reject(new Error('The upload could not reach the server. Check your connection and retry.'))
    })
    request.addEventListener('abort', () => {
      reject(new Error('Upload cancelled.'))
    })

    const abort = () => request.abort()
    options.signal?.addEventListener('abort', abort, { once: true })
    request.addEventListener('loadend', () => options.signal?.removeEventListener('abort', abort))
    request.addEventListener('timeout', () => reject(new Error('The upload timed out. Your selected file is still available; retry when connected.')))
    request.send(raw ? file : form)
  })
}

/**
 * An API failure that kept the server's per-field detail.
 *
 * `sendJson` collapses a 422 to its envelope message — "Please correct the
 * highlighted fields." — which is exactly the generic string these forms must
 * not show. Field errors are needed to put "BPM must be at least 40." under the
 * BPM input, so the envelope's `fieldErrors` is carried through here.
 */
export class FieldError extends Error {
  readonly fields: Record<string, string[]>
  readonly status: number

  constructor(message: string, fields: Record<string, string[]>, status: number) {
    super(message)
    this.name = 'FieldError'
    this.fields = fields
    this.status = status
  }
}

interface ErrorEnvelope {
  error?: { code?: string; message?: string; fieldErrors?: Record<string, string[]> }
}

/**
 * A field-aware `sendJson`.
 *
 * Same CSRF contract as `@/components/cart/cart-client` — the `roro_csrf`
 * cookie echoed in the `x-roro-csrf` header — and the same rule that the
 * server's message is shown verbatim. It exists only because the shared helper
 * discards `fieldErrors`; use `sendJson` wherever a single message is enough.
 */
export async function sendJsonWithFields<T>(
  path: string,
  method: 'POST' | 'PATCH' | 'DELETE',
  body?: unknown,
): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: {
      [CSRF_HEADER]: csrfToken(),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })

  if (!response.ok) {
    let message = `That did not work (${response.status}). Please try again.`
    let fields: Record<string, string[]> = {}
    try {
      const parsed = (await response.json()) as ErrorEnvelope
      if (parsed.error?.message) message = parsed.error.message
      if (parsed.error?.fieldErrors) fields = parsed.error.fieldErrors
    } catch {
      // A non-JSON body leaves the status message.
    }
    throw new FieldError(message, fields, response.status)
  }

  if (response.status === 204) return undefined as unknown as T
  return (await response.json()) as T
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong. Please try again.'
}

export function fieldErrorsOf(error: unknown): Record<string, string[]> {
  return error instanceof FieldError ? error.fields : {}
}

/** First message for one field, or undefined. */
export function fieldError(
  fields: Record<string, string[]>,
  name: string,
): string | undefined {
  return fields[name]?.[0]
}

/** Human-readable byte size for hints and file summaries. */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || bytes < 0) return '—'
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unit]}`
}
