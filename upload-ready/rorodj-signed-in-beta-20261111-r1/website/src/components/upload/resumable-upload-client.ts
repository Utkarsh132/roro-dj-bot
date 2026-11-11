'use client'

import { UPLOAD_CHUNK_BYTES, type UploadHash } from './upload-hash'
import type { UploadedAssetSummary, UploadOptions } from './upload-client'

interface UploadStatus {
  id: string; state: string; byteSize: number; sha256: string; chunkSize: number
  totalParts: number; completedParts: number[]; expiresAt: string; asset?: UploadedAssetSummary
}
interface Envelope { upload?: UploadStatus; asset?: UploadedAssetSummary; error?: { message?: string } }
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const isDigest = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
export function safeUploadEnvelope(value: unknown): Envelope {
  if (!isObject(value)) return {}
  return value as Envelope
}
export function validUploadStatus(value: unknown): value is UploadStatus {
  if (!isObject(value) || typeof value.id !== 'string' || !value.id || value.id.length > 128
    || typeof value.state !== 'string' || !['OPEN', 'FINALIZING', 'COMPLETE', 'CANCELLED', 'EXPIRED', 'CLEANING'].includes(value.state)
    || !Number.isSafeInteger(value.byteSize) || Number(value.byteSize) <= 0 || Number(value.byteSize) > 1024 * 1024 * 1024
    || !isDigest(value.sha256) || value.chunkSize !== UPLOAD_CHUNK_BYTES
    || value.totalParts !== Math.ceil(Number(value.byteSize) / UPLOAD_CHUNK_BYTES)
    || typeof value.expiresAt !== 'string' || !Number.isFinite(Date.parse(value.expiresAt)) || !Array.isArray(value.completedParts)) return false
  return value.completedParts.every(number => Number.isInteger(number) && number >= 0 && number < Number(value.totalParts))
    && new Set(value.completedParts).size === value.completedParts.length
}
function validHash(value: unknown, size: number): value is UploadHash {
  return isObject(value) && value.byteSize === size && isDigest(value.sha256) && Array.isArray(value.partHashes)
    && value.partHashes.length === Math.ceil(size / UPLOAD_CHUNK_BYTES) && value.partHashes.every(isDigest)
}
export function validAcceptedUpload(value: unknown, size: number, purpose: string): value is UploadedAssetSummary {
  return isObject(value) && typeof value.id === 'string' && value.id.length > 0 && value.id.length <= 128
    && value.status === 'READY' && value.byteSize === size && value.purpose === purpose
    && (value.mimeType === null || typeof value.mimeType === 'string')
    && (value.originalName === null || typeof value.originalName === 'string')
    && (value.durationSeconds === null || typeof value.durationSeconds === 'number' && Number.isFinite(value.durationSeconds) && value.durationSeconds >= 0)
}
function csrf(): string {
  const part = document.cookie.split(';').map(x => x.trim()).find(x => x.startsWith('roro_csrf='))
  return part ? decodeURIComponent(part.slice('roro_csrf='.length)) : ''
}
function cancelled(): Error { return new Error('Upload cancelled.') }
function checkAbort(signal?: AbortSignal): void { if (signal?.aborted) throw cancelled() }

export function prepareUpload(file: File, options: UploadOptions): Promise<UploadHash> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) { reject(cancelled()); return }
    const worker = new Worker(new URL('./upload-hash.worker.ts', import.meta.url), { type: 'module' })
    let settled = false
    const finish = (error?: Error, result?: UploadHash) => {
      if (settled) return
      settled = true
      worker.terminate(); options.signal?.removeEventListener('abort', abort)
      if (error) reject(error); else resolve(result!)
    }
    const abort = () => finish(cancelled())
    options.signal?.addEventListener('abort', abort, { once: true })
    worker.addEventListener('error', () => finish(new Error('The file could not be prepared. Choose it again to retry.')))
    worker.addEventListener('message', (event: MessageEvent<unknown>) => {
      if (settled) return
      const data = event.data
      if (!isObject(data)) { finish(new Error('The file could not be prepared. Choose it again.')); return }
      if (data.type === 'progress' && typeof data.percent === 'number' && Number.isFinite(data.percent)) options.onProgress?.(Math.max(0, Math.min(100, data.percent)))
      else if (data.type === 'done') {
        if (validHash(data.result, file.size)) finish(undefined, data.result)
        else finish(new Error('The file could not be prepared. Choose it again.'))
      } else if (data.type === 'error') finish(new Error('The file could not be prepared. Choose it again to retry.'))
    })
    try { worker.postMessage({ file }) } catch { finish(new Error('This browser could not prepare the file. Choose it again.')) }
  })
}

async function request(path: string, method: 'POST' | 'GET' | 'DELETE', signal?: AbortSignal, body?: unknown, timeoutMs = 15_000): Promise<Envelope> {
  checkAbort(signal)
  const controller = new AbortController()
  const abort = () => controller.abort()
  signal?.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(abort, timeoutMs)
  try {
    const response = await fetch(path, { method, signal: controller.signal, credentials: 'same-origin', cache: 'no-store', redirect: 'error',
      headers: { 'x-roro-csrf': csrf(), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    let parsed: Envelope = {}
    try { parsed = safeUploadEnvelope(await response.json()) } catch { /* Preserve a safe status-specific error. */ }
    if (!response.ok) throw new Error(typeof parsed.error?.message === 'string' ? parsed.error.message : `The upload could not continue (${response.status}). Choose the same file to retry.`)
    return parsed
  } catch (error) {
    if (controller.signal.aborted && !signal?.aborted) throw new Error('The server did not respond. Choose the same file to recover your saved upload.')
    throw error
  } finally { clearTimeout(timer); signal?.removeEventListener('abort', abort) }
}

function sendPart(id: string, number: number, file: File, hashes: UploadHash, options: UploadOptions, completedBytes: number): Promise<UploadStatus> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) { reject(cancelled()); return }
    const offset = number * UPLOAD_CHUNK_BYTES
    const chunk = file.slice(offset, Math.min(offset + UPLOAD_CHUNK_BYTES, file.size))
    const xhr = new XMLHttpRequest()
    xhr.open('PUT', `/api/assets/uploads/${encodeURIComponent(id)}/parts/${number}`)
    xhr.timeout = 15 * 60_000
    for (const [name, value] of Object.entries({ 'Content-Type': 'application/octet-stream', 'x-roro-csrf': csrf(),
      'x-roro-upload-offset': String(offset), 'x-roro-upload-size': String(chunk.size), 'x-roro-upload-sha256': hashes.partHashes[number] })) xhr.setRequestHeader(name, value)
    const abort = () => xhr.abort()
    options.signal?.addEventListener('abort', abort, { once: true })
    xhr.addEventListener('loadend', () => options.signal?.removeEventListener('abort', abort))
    xhr.upload.addEventListener('progress', event => options.onProgress?.(Math.min(100, (completedBytes + event.loaded) / file.size * 100)))
    xhr.addEventListener('load', () => {
      let parsed: Envelope = {}
      try { parsed = safeUploadEnvelope(JSON.parse(xhr.responseText)) } catch { /* No private server detail. */ }
      if (xhr.status >= 200 && xhr.status < 300 && validUploadStatus(parsed.upload)
        && parsed.upload.id === id && parsed.upload.sha256 === hashes.sha256 && parsed.upload.byteSize === file.size
        && parsed.upload.completedParts.includes(number)) resolve(parsed.upload)
      else reject(new Error(typeof parsed.error?.message === 'string' ? parsed.error.message : 'The connection interrupted the upload. Choose the same file to resume.'))
    })
    xhr.addEventListener('error', () => reject(new Error('The connection interrupted the upload. Choose the same file to resume.')))
    xhr.addEventListener('timeout', () => reject(new Error('The connection was too slow. Choose the same file to resume your saved progress.')))
    xhr.addEventListener('abort', () => reject(cancelled()))
    xhr.send(chunk)
  })
}

/** Server-owned status is the resume record. No filenames, hashes or credentials are cached in browser storage. */
export async function uploadResumable(file: File, options: UploadOptions): Promise<UploadedAssetSummary> {
  options.onStage?.('preparing')
  const hashes = await prepareUpload(file, options)
  checkAbort(options.signal)
  let id: string | undefined
  try {
    const created = await request('/api/assets/uploads', 'POST', options.signal,
      { purpose: options.purpose, visibility: options.visibility, filename: file.name, byteSize: file.size, sha256: hashes.sha256 })
    if (!validUploadStatus(created.upload)) throw new Error('The server did not return upload status. Choose the same file to retry.')
    let status = created.upload; id = status.id
    if (status.sha256 !== hashes.sha256 || status.byteSize !== file.size || status.chunkSize !== UPLOAD_CHUNK_BYTES)
      throw new Error('This file does not match the saved upload. Choose the original file.')
    if (status.state === 'COMPLETE' && validAcceptedUpload(status.asset, file.size, options.purpose)) { options.onProgress?.(100); return status.asset }
    if (status.state === 'COMPLETE') throw new Error('This completed file is unavailable. Check your uploads before trying again.')
    if (status.state === 'FINALIZING') throw new Error('The server is still checking this upload. Choose the same file again shortly.')
    options.onStage?.('uploading')
    let completedBytes = status.completedParts.reduce((sum, number) => sum + Math.min(UPLOAD_CHUNK_BYTES, file.size - number * UPLOAD_CHUNK_BYTES), 0)
    options.onProgress?.(completedBytes / file.size * 100)
    for (let number = 0; number < hashes.partHashes.length; number++) {
      checkAbort(options.signal)
      if (status.completedParts.includes(number)) continue
      status = await sendPart(id, number, file, hashes, options, completedBytes)
      completedBytes += Math.min(UPLOAD_CHUNK_BYTES, file.size - number * UPLOAD_CHUNK_BYTES)
    }
    options.onStage?.('checking'); options.onProgress?.(100)
    const completed = await request(`/api/assets/uploads/${encodeURIComponent(id)}/complete`, 'POST', options.signal, undefined, 45 * 60_000)
    if (!validAcceptedUpload(completed.asset, file.size, options.purpose)) throw new Error('The upload is being checked. Choose the same file again to recover its result.')
    return completed.asset
  } catch (error) {
    // Explicit Cancel discards; navigation/network loss retains parts for a new authenticated retry.
    if (id && options.signal?.aborted && options.signal.reason === 'discard-upload') {
      const cleanup = new AbortController(); const timer = setTimeout(() => cleanup.abort(), 5000)
      try { await request(`/api/assets/uploads/${encodeURIComponent(id)}`, 'DELETE', cleanup.signal) } catch { /* Expiry cleanup remains authoritative. */ }
      finally { clearTimeout(timer) }
    }
    if (options.signal?.aborted) throw cancelled()
    throw error
  }
}
