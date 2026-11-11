import 'server-only'
import { createHash, randomUUID } from 'node:crypto'
import { Prisma, type Asset, type UploadPart, type UploadReservation } from '@/generated/prisma'
import type { AuthContext } from '@/lib/auth'
import { db, type DbClient } from '@/lib/db'
import { AppError, badRequest, conflict, notFound, unauthenticated } from '@/lib/errors'
import { getStorage, sanitiseFilename, type StorageDriver } from '@/lib/storage'
import { DatabaseQueue } from '@/lib/queue/db-queue'
import { boundedUploadBody, peekUploadBody } from '@/lib/upload-body'
import { createAsset, maxUploadBytesFor } from './asset-service'
import { withTransaction } from './auth-service'
import { STREAM_UPLOAD_PURPOSES, streamedUploadMimeType } from './streamed-asset-service'

export const RESUMABLE_UPLOAD_LIMITS = { chunkSize: 4 * 1024 * 1024, openPerUser: 2, reservedBytes: 4 * 1024 * 1024 * 1024,
  attemptBytes: 4 * 1024 * 1024 * 1024, finalAttempts: 4, attempts: 1024,
  expiresMs: 24 * 60 * 60_000, partDeadlineMs: 15 * 60_000, partLeaseMs: 17 * 60_000,
  finalDeadlineMs: 45 * 60_000, finalLeaseMs: 2 * 60_000, renewMs: 30_000 } as const
const digest = /^[a-f0-9]{64}$/i
type Reservation = UploadReservation & { parts: UploadPart[]; asset: Asset | null }
export interface UploadStatus {
  id: string; state: string; byteSize: number; sha256: string; chunkSize: number; totalParts: number
  expiresAt: string; completedParts: number[]; asset?: Pick<Asset, 'id' | 'purpose' | 'mimeType' | 'byteSize' | 'originalName' | 'durationSeconds' | 'status'>
}
export interface ReservationInput {
  purpose: typeof STREAM_UPLOAD_PURPOSES[number]; visibility: 'PRIVATE' | 'RESTRICTED'
  filename: string; byteSize: number; sha256: string
}
function status(row: Reservation): UploadStatus {
  return { id: row.id, state: row.state, byteSize: row.byteSize, sha256: row.sha256,
    chunkSize: row.chunkSize, totalParts: Math.ceil(row.byteSize / row.chunkSize), expiresAt: row.expiresAt.toISOString(),
    completedParts: row.parts.filter(p => p.state === 'READY').map(p => p.number).sort((a, b) => a - b),
    ...(row.state === 'COMPLETE' && row.asset ? { asset: { id: row.asset.id, purpose: row.asset.purpose, mimeType: row.asset.mimeType,
      byteSize: row.asset.byteSize, originalName: row.asset.originalName, durationSeconds: row.asset.durationSeconds, status: row.asset.status } } : {}) }
}
async function authority(auth: AuthContext, tx: DbClient, exclusive = false): Promise<void> {
  const users = exclusive
    ? await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`SELECT "id" FROM "User" WHERE "id"=${auth.user.id} AND "deletedAt" IS NULL AND "status" NOT IN ('SUSPENDED','DEACTIVATED') FOR UPDATE`)
    : await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`SELECT "id" FROM "User" WHERE "id"=${auth.user.id} AND "deletedAt" IS NULL AND "status" NOT IN ('SUSPENDED','DEACTIVATED') FOR SHARE`)
  if (!users.length) throw unauthenticated()
  const sessions = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`SELECT "id" FROM "Session" WHERE "id"=${auth.sessionId} AND "userId"=${auth.user.id} AND "revokedAt" IS NULL AND "expiresAt">CURRENT_TIMESTAMP FOR SHARE`)
  if (!sessions.length) throw unauthenticated()
}
async function owned(auth: AuthContext, id: string, tx: DbClient, lock = false): Promise<Reservation> {
  if (lock) await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "UploadReservation" WHERE "id"=${id} AND "ownerId"=${auth.user.id} FOR UPDATE`)
  const row = await tx.uploadReservation.findFirst({ where: { id, ownerId: auth.user.id }, include: { parts: true, asset: true } })
  if (!row) throw notFound('Upload not found.')
  return row
}
function open(row: Reservation): void {
  if (row.expiresAt.getTime() <= Date.now()) throw new AppError('GONE', 'This upload expired. Select the file to start again.')
  if (!['OPEN', 'FINALIZING'].includes(row.state)) throw conflict('This upload can no longer receive files.')
}
function freeLease(row: Reservation): void {
  if (row.leaseToken && row.leaseExpiresAt && row.leaseExpiresAt.getTime() > Date.now()) throw conflict('Another upload operation is in progress. Please retry shortly.')
  if (row.ownedKeys.length >= RESUMABLE_UPLOAD_LIMITS.attempts) throw conflict('This upload has reached its retry limit. Start a new upload.')
}
function attemptKey(row: Pick<UploadReservation, 'ownerId' | 'id'>, kind: string) {
  const writeUntil = Date.now() + (kind === 'part' ? RESUMABLE_UPLOAD_LIMITS.partDeadlineMs : RESUMABLE_UPLOAD_LIMITS.finalDeadlineMs) + 2 * 60_000
  return `upload-reservations/${row.ownerId}/${row.id}/${writeUntil}-${randomUUID()}.${kind}`
}
async function settleAttempt(client: DbClient, ownerId: string, id: string, key: string): Promise<void> {
  // The caller knows its writer Promise has settled. A timeout/expired lease
  // alone never reaches this write. Exact ownership was persisted before I/O.
  await client.$executeRaw(Prisma.sql`UPDATE "UploadReservation" SET "settledKeys"=array_append("settledKeys",${key}), "updatedAt"=CURRENT_TIMESTAMP
    WHERE "id"=${id} AND "ownerId"=${ownerId} AND ${key}=ANY("ownedKeys") AND NOT (${key}=ANY("settledKeys"))`)
}
async function admitAttempt(tx: DbClient, row: Reservation, kind: 'part' | 'complete'): Promise<void> {
  if (kind === 'complete' && row.ownedKeys.filter(key => key.endsWith('.complete')).length >= RESUMABLE_UPLOAD_LIMITS.finalAttempts) throw conflict('This upload has reached its finalization retry limit. Cancel it and start again.')
  await tx.$queryRaw(Prisma.sql`SELECT pg_advisory_xact_lock(1380930127, 1431325772)::text AS locked`)
  const usage = await tx.$queryRaw<Array<{ bytes: bigint }>>(Prisma.sql`SELECT COALESCE(SUM(
    "byteSize"::bigint * (SELECT COUNT(*) FROM unnest("ownedKeys") AS key WHERE key LIKE '%.complete') +
    LEAST("byteSize", "chunkSize")::bigint * (SELECT COUNT(*) FROM unnest("ownedKeys") AS key WHERE key LIKE '%.part')
  ),0)::bigint AS bytes FROM "UploadReservation" WHERE "cleanedAt" IS NULL`)
  const added = kind === 'complete' ? row.byteSize : Math.min(row.byteSize, row.chunkSize)
  if (Number(usage[0]?.bytes ?? 0) + added > RESUMABLE_UPLOAD_LIMITS.attemptBytes) throw new AppError('CAPACITY_EXCEEDED', 'Upload scratch capacity is temporarily full. Cancel unused uploads and retry after cleanup.')
}
function abortScope(signal: AbortSignal, ms: number) {
  const abort = new AbortController()
  const endsAt = Date.now() + ms
  const timer = setTimeout(() => abort.abort(new AppError('REQUEST_TIMEOUT', 'The upload took too long. Resume it when connected.')), ms)
  timer.unref?.()
  const combined = AbortSignal.any([signal, abort.signal])
  return { signal: combined, abort, close: () => clearTimeout(timer), check: () => {
    if (Date.now() >= endsAt) abort.abort(new AppError('REQUEST_TIMEOUT', 'The upload took too long. Resume it when connected.'))
    combined.throwIfAborted()
  } }
}

export async function createUploadReservation(auth: AuthContext, input: ReservationInput, client: DbClient = db, storage = getStorage()): Promise<UploadStatus> {
  if (!Number.isSafeInteger(input.byteSize) || input.byteSize <= 0) throw badRequest('That upload is empty.')
  if (input.byteSize > maxUploadBytesFor(input.purpose)) throw new AppError('PAYLOAD_TOO_LARGE', 'That file exceeds the upload limit.')
  if (Math.ceil(input.byteSize / RESUMABLE_UPLOAD_LIMITS.chunkSize) > 256) throw new AppError('PAYLOAD_TOO_LARGE', 'That file exceeds the resumable upload limit.')
  if (!digest.test(input.sha256)) throw badRequest('Provide the file SHA-256 checksum.')
  const filename = sanitiseFilename(input.filename)
  return withTransaction(client, async tx => {
    await authority(auth, tx, true)
    const previous = await tx.uploadReservation.findFirst({ where: { ownerId: auth.user.id, purpose: input.purpose, visibility: input.visibility,
      originalName: filename, byteSize: input.byteSize, sha256: input.sha256.toLowerCase(), state: { in: ['OPEN', 'FINALIZING', 'COMPLETE'] },
      expiresAt: { gt: new Date() } }, include: { parts: true, asset: true }, orderBy: { createdAt: 'desc' } })
    if (previous && (previous.state !== 'COMPLETE' || previous.asset?.status === 'READY')) return status(previous)
    const count = await tx.uploadReservation.count({ where: { ownerId: auth.user.id, state: { in: ['OPEN', 'FINALIZING'] }, expiresAt: { gt: new Date() } } })
    if (count >= RESUMABLE_UPLOAD_LIMITS.openPerUser) throw conflict('Finish or cancel an existing upload before starting another.')
    // Serialize the logical byte reservation across every app instance. This
    // caps new resumable scratch growth; it is not a disk-free measurement.
    await tx.$queryRaw(Prisma.sql`SELECT pg_advisory_xact_lock(1380930127, 1431325772)::text AS locked`)
    const reserved = await tx.uploadReservation.aggregate({ where: { state: { in: ['OPEN', 'FINALIZING'] }, expiresAt: { gt: new Date() } }, _sum: { byteSize: true } })
    if ((reserved._sum.byteSize ?? 0) + input.byteSize > RESUMABLE_UPLOAD_LIMITS.reservedBytes) throw new AppError('CAPACITY_EXCEEDED', 'Upload capacity is temporarily full. Please retry later.')
    const row = await tx.uploadReservation.create({ data: { ownerId: auth.user.id, purpose: input.purpose, visibility: input.visibility,
      originalName: filename, byteSize: input.byteSize, sha256: input.sha256.toLowerCase(), chunkSize: RESUMABLE_UPLOAD_LIMITS.chunkSize,
      storageBucket: storage.bucket, state: 'OPEN', expiresAt: new Date(Date.now() + RESUMABLE_UPLOAD_LIMITS.expiresMs) }, include: { parts: true, asset: true } })
    return status(row)
  })
}
export async function getUploadStatus(auth: AuthContext, id: string, client: DbClient = db): Promise<UploadStatus> {
  return withTransaction(client, async tx => { await authority(auth, tx); return status(await owned(auth, id, tx)) })
}
export async function putUploadPart(auth: AuthContext, id: string, number: number, request: Request,
  input: { offset: number; byteSize: number; sha256: string }, client: DbClient = db, storage = getStorage()): Promise<UploadStatus> {
  if (!digest.test(input.sha256)) throw badRequest('Provide the chunk SHA-256 checksum.')
  request.signal.throwIfAborted()
  if (!request.body) throw badRequest('Attach the chunk bytes.')
  const contentLength = request.headers.get('content-length')
  if (contentLength && (!/^\d+$/.test(contentLength) || Number(contentLength) !== input.byteSize)) throw badRequest('The chunk length does not match its declared size.')
  if (!storage.putStream) throw new AppError('DEPENDENCY_UNAVAILABLE', 'Uploads are temporarily unavailable.')
  const token = randomUUID()
  const claim = await withTransaction(client, async tx => {
    await authority(auth, tx); const row = await owned(auth, id, tx, true); open(row)
    if (row.storageBucket !== storage.bucket) throw conflict('The upload storage configuration changed. Please start a new upload.')
    if (row.state !== 'OPEN') throw conflict('This upload is being finalized.')
    const offset = number * row.chunkSize; const byteSize = Math.min(row.chunkSize, row.byteSize - offset)
    if (!Number.isSafeInteger(number) || number < 0 || byteSize <= 0 || offset !== input.offset || byteSize !== input.byteSize) throw badRequest('The chunk offset or size is incorrect.')
    const previous = row.parts.find(p => p.number === number)
    if (previous?.state === 'READY') {
      if (previous.sha256 !== input.sha256.toLowerCase() || previous.byteSize !== byteSize || previous.offset !== offset) throw conflict('A different chunk already occupies this position.')
      return { duplicate: true as const, row }
    }
    freeLease(row)
    await admitAttempt(tx, row, 'part')
    const key = attemptKey(row, 'part'); const expires = new Date(Date.now() + RESUMABLE_UPLOAD_LIMITS.partLeaseMs)
    await tx.uploadReservation.update({ where: { id: row.id }, data: { leaseToken: token, leaseExpiresAt: expires, ownedKeys: { push: key } } })
    const part = await tx.uploadPart.upsert({ where: { uploadId_number: { uploadId: id, number } },
      create: { uploadId: id, number, offset, byteSize, sha256: input.sha256.toLowerCase(), storageKey: key, state: 'WRITING', leaseToken: token, leaseExpiresAt: expires },
      update: { offset, byteSize, sha256: input.sha256.toLowerCase(), storageKey: key, state: 'WRITING', leaseToken: token, leaseExpiresAt: expires } })
    return { duplicate: false as const, row, part }
  })
  if (claim.duplicate) { await request.body?.cancel().catch(() => undefined); return status(claim.row) }
  const scope = abortScope(request.signal, RESUMABLE_UPLOAD_LIMITS.partDeadlineMs)
  let writerStarted = false; let writerAcknowledged = false
  try {
    // Next route handlers can supply a proxied Request. Passing that proxy to
    // Undici's constructor fails its private-brand check; read the original
    // body directly and replace only the signal used by our bounded reader.
    const bodyRequest = { body: request.body, headers: request.headers, signal: scope.signal }
    const body = boundedUploadBody(bodyRequest, input.byteSize, { deadlineMs: RESUMABLE_UPLOAD_LIMITS.partDeadlineMs, idleTimeoutMs: 30_000 })
    writerStarted = true
    const stored = await storage.putStream(claim.part.storageKey, body, { byteSize: input.byteSize, signal: scope.signal, contentType: 'application/octet-stream', cacheControl: 'private, no-store' })
    writerAcknowledged = true
    const stat = await storage.stat(claim.part.storageKey)
    if (!stat || stat.byteSize !== input.byteSize || stored.byteSize !== input.byteSize || stored.sha256 !== input.sha256.toLowerCase()) throw badRequest('The stored chunk does not match its checksum. Resume to retry it.')
    scope.check()
    return await withTransaction(client, async tx => {
      await authority(auth, tx); const row = await owned(auth, id, tx, true); open(row)
      if (row.state !== 'OPEN' || row.leaseToken !== token || !row.leaseExpiresAt || row.leaseExpiresAt.getTime() <= Date.now()) throw conflict('This upload operation no longer owns its lease.')
      scope.check()
      const updated = await tx.uploadPart.updateMany({ where: { id: claim.part.id, uploadId: id, state: 'WRITING', leaseToken: token, storageKey: claim.part.storageKey }, data: { state: 'READY', leaseToken: null, leaseExpiresAt: null } })
      if (updated.count !== 1) throw conflict('This chunk was superseded. Resume to check the current upload.')
      await tx.uploadReservation.update({ where: { id }, data: { leaseToken: null, leaseExpiresAt: null } })
      return status(await owned(auth, id, tx))
    })
  } finally {
    scope.close()
    if (!writerStarted || writerAcknowledged || storage.name === 'local') await settleAttempt(client, auth.user.id, id, claim.part.storageKey).catch(() => undefined)
    // Never delete bytes on an ambiguous database acknowledgement. Every attempt
    // key was persisted before writing and remains available for safe cleanup.
    await client.uploadReservation.updateMany({ where: { id, ownerId: auth.user.id, state: 'OPEN', leaseToken: token }, data: { leaseToken: null, leaseExpiresAt: null } }).catch(() => undefined)
  }
}

function checkedParts(row: Reservation): UploadPart[] {
  const parts = [...row.parts].sort((a, b) => a.number - b.number)
  if (parts.length !== Math.ceil(row.byteSize / row.chunkSize) || parts.some((p, n) => p.state !== 'READY' || p.number !== n || p.offset !== n * row.chunkSize || p.byteSize !== Math.min(row.chunkSize, row.byteSize - p.offset))) throw conflict('Upload all missing chunks before finalizing.')
  return parts
}
function assembledParts(parts: UploadPart[], storage: StorageDriver, signal: AbortSignal, invalid: (part: UploadPart) => Promise<void>, check: () => void): ReadableStream<Uint8Array> {
  let index = 0; let reader: ReadableStreamDefaultReader<Uint8Array> | null = null
  let size = 0; let hash = createHash('sha256')
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        check()
        if (!reader) {
          if (index === parts.length) { controller.close(); return }
          const part = parts[index]; const stat = await storage.stat(part.storageKey)
          if (!stat || stat.byteSize !== part.byteSize) { await invalid(part); throw badRequest('A stored chunk is missing or incomplete. Resume to send it again.') }
          reader = (await storage.openRead(part.storageKey, { signal })).getReader(); size = 0; hash = createHash('sha256')
        }
        const next = await reader.read(); check()
        if (!next.done) {
          size += next.value.byteLength
          if (size > parts[index].byteSize) { await invalid(parts[index]); throw badRequest('A stored chunk has changed. Resume to send it again.') }
          hash.update(next.value); controller.enqueue(next.value); return
        }
        if (size !== parts[index].byteSize || hash.digest('hex') !== parts[index].sha256) { await invalid(parts[index]); throw badRequest('A stored chunk failed its checksum. Resume to send it again.') }
        reader.releaseLock(); reader = null; index++
        // A pull may finish a part without emitting. The next read advances the
        // stream, without collecting chunks or recursing through the whole file.
        if (index === parts.length) controller.close()
        else { const nextPart = parts[index]; const stat = await storage.stat(nextPart.storageKey)
          if (!stat || stat.byteSize !== nextPart.byteSize) { await invalid(nextPart); throw badRequest('A stored chunk is missing or incomplete. Resume to send it again.') }
          reader = (await storage.openRead(nextPart.storageKey, { signal })).getReader(); size = 0; hash = createHash('sha256')
          const start = await reader.read(); check()
          if (start.done) { await invalid(nextPart); throw badRequest('A stored chunk is empty. Resume to send it again.') }
          size += start.value.byteLength; hash.update(start.value); controller.enqueue(start.value)
        }
      } catch (error) { await reader?.cancel(error).catch(() => undefined); controller.error(error) }
    },
    async cancel(reason) { await reader?.cancel(reason).catch(() => undefined); try { reader?.releaseLock() } catch { /* cancellation */ } },
  }, { highWaterMark: 0 })
}
export async function completeUploadReservation(auth: AuthContext, id: string, requestSignal: AbortSignal,
  client: DbClient = db, storage = getStorage()): Promise<{ asset: Asset; variants: []; upload: UploadStatus }> {
  if (!storage.putStream) throw new AppError('DEPENDENCY_UNAVAILABLE', 'Uploads are temporarily unavailable.')
  requestSignal.throwIfAborted()
  const token = randomUUID()
  const claim = await withTransaction(client, async tx => {
    await authority(auth, tx); const row = await owned(auth, id, tx, true)
    if (row.state === 'COMPLETE' && row.asset) return { complete: true as const, row }
    open(row); freeLease(row)
    if (row.storageBucket !== storage.bucket) throw conflict('The upload storage configuration changed. Please start a new upload.')
    const parts = checkedParts(row); await admitAttempt(tx, row, 'complete'); const key = attemptKey(row, 'complete')
    await tx.uploadReservation.update({ where: { id }, data: { state: 'FINALIZING', leaseToken: token, leaseExpiresAt: new Date(Date.now() + RESUMABLE_UPLOAD_LIMITS.finalLeaseMs), finalStorageKey: key, ownedKeys: { push: key } } })
    return { complete: false as const, row, parts, key }
  })
  if (claim.complete) { requestSignal.throwIfAborted(); return { asset: claim.row.asset!, variants: [], upload: status(claim.row) } }
  const scope = abortScope(requestSignal, RESUMABLE_UPLOAD_LIMITS.finalDeadlineMs)
  let writerStarted = false; let writerAcknowledged = false
  let renewal: Promise<void> | null = null
  const renew = setInterval(() => {
    if (renewal) return
    renewal = client.uploadReservation.updateMany({ where: { id, ownerId: auth.user.id, state: 'FINALIZING', leaseToken: token, leaseExpiresAt: { gt: new Date() } }, data: { leaseExpiresAt: new Date(Date.now() + RESUMABLE_UPLOAD_LIMITS.finalLeaseMs) } })
      .then(result => { if (result.count !== 1) throw conflict('The upload finalization lease ended. Resume to retry.') })
      .catch(error => { scope.abort.abort(error) }).finally(() => { renewal = null })
  }, RESUMABLE_UPLOAD_LIMITS.renewMs)
  renew.unref?.()
  try {
    const source = assembledParts(claim.parts, storage, scope.signal, async part => {
      await withTransaction(client, async tx => {
        const row = await owned(auth, id, tx, true)
        if (row.state !== 'FINALIZING' || row.leaseToken !== token) return
        await tx.uploadPart.updateMany({ where: { id: part.id, uploadId: id, storageKey: part.storageKey, state: 'READY' }, data: { state: 'INVALID' } })
      })
    }, scope.check)
    const peeked = await peekUploadBody(source)
    const mimeType = streamedUploadMimeType(peeked.prefix, claim.row.purpose)
    writerStarted = true
    const stored = await storage.putStream(claim.key, peeked.body, { byteSize: claim.row.byteSize, signal: scope.signal, contentType: mimeType,
      cacheControl: 'private, no-store', downloadFilename: claim.row.originalName })
    writerAcknowledged = true
    const stat = await storage.stat(claim.key)
    if (!stat || stat.byteSize !== claim.row.byteSize || stored.byteSize !== claim.row.byteSize) throw badRequest('The stored complete file could not be verified. Resume to retry.')
    if (stored.sha256 !== claim.row.sha256) {
      // Per-part hashes passed. A wrong immutable whole-file identity cannot be
      // repaired in this reservation; terminate it so durable cleanup can free
      // its exact scratch keys instead of repeating whole-file copies.
      await client.uploadReservation.updateMany({ where: { id, ownerId: auth.user.id, state: 'FINALIZING', leaseToken: token }, data: { state: 'CANCELLED', leaseToken: null, leaseExpiresAt: null } })
      throw badRequest('The complete file does not match its checksum. Select the original file to start again.')
    }
    scope.check()
    return await withTransaction(client, async tx => {
      await authority(auth, tx); const row = await owned(auth, id, tx, true); open(row)
      if (row.state !== 'FINALIZING' || row.leaseToken !== token || row.finalStorageKey !== claim.key || !row.leaseExpiresAt || row.leaseExpiresAt.getTime() <= Date.now()) throw conflict('The finalization was superseded. Resume to check its result.')
      scope.check()
      const accepted = await createAsset(auth.user, { purpose: row.purpose, visibility: row.visibility, mimeType, byteSize: row.byteSize,
        sha256: stored.sha256, originalName: row.originalName, storageKey: claim.key, storageBucket: storage.bucket, status: 'READY' }, tx)
      await tx.uploadReservation.update({ where: { id }, data: { state: 'COMPLETE', assetId: accepted.asset.id, leaseToken: null, leaseExpiresAt: null } })
      return { asset: accepted.asset, variants: [] as [], upload: status(await owned(auth, id, tx)) }
    })
  } finally {
    clearInterval(renew); scope.close(); if (renewal) await renewal
    if (!writerStarted || writerAcknowledged || storage.name === 'local') await settleAttempt(client, auth.user.id, id, claim.key).catch(() => undefined)
    // A retry can take a new lease immediately after a confirmed failed attempt.
    // COMPLETE or an unavailable database preserves its final object and ID.
    await client.uploadReservation.updateMany({ where: { id, ownerId: auth.user.id, state: 'FINALIZING', leaseToken: token }, data: { state: 'OPEN', leaseToken: null, leaseExpiresAt: null } }).catch(() => undefined)
  }
}
export async function cancelUploadReservation(auth: AuthContext, id: string, client: DbClient = db): Promise<UploadStatus> {
  return withTransaction(client, async tx => {
    await authority(auth, tx); const row = await owned(auth, id, tx, true)
    if (row.state === 'COMPLETE') return status(row)
    await tx.uploadReservation.update({ where: { id }, data: { state: 'CANCELLED' } })
    return status(await owned(auth, id, tx))
  })
}

/** Only new, persisted reservation keys are eligible. Unknown legacy objects
 * have no authoritative ownership ledger and are deliberately untouched. */
async function actionableUploadReservations(client: DbClient, storageBucket: string, now: Date, limit: number) {
  // Filter before LIMIT: unknown-only tombstones must neither generate jobs
  // forever nor occupy every cleanup slot ahead of reclaimable reservations.
  return client.$queryRaw<Array<{ id: string }>>(Prisma.sql`SELECT r."id" FROM "UploadReservation" r
    WHERE r."storageBucket"=${storageBucket} AND r."cleanedAt" IS NULL
      AND (r."state" IN ('COMPLETE','CANCELLED','EXPIRED','CLEANING')
        OR (r."state" IN ('OPEN','FINALIZING') AND r."expiresAt"<=${now}))
      AND (r."leaseToken" IS NULL OR r."leaseExpiresAt"<=${now})
      AND (
        NOT EXISTS (SELECT 1 FROM unnest(r."ownedKeys") AS owned(key)
          WHERE NOT EXISTS (SELECT 1 FROM "Asset" a WHERE a."storageBucket"=r."storageBucket" AND a."storageKey"=owned.key))
        OR EXISTS (SELECT 1 FROM unnest(r."ownedKeys") AS owned(key)
          WHERE NOT EXISTS (SELECT 1 FROM "Asset" a WHERE a."storageBucket"=r."storageBucket" AND a."storageKey"=owned.key)
            AND (owned.key=ANY(r."settledKeys") OR EXISTS (
              SELECT 1 FROM "UploadPart" p WHERE p."uploadId"=r."id" AND p."state"='READY' AND p."storageKey"=owned.key)))
      ) ORDER BY r."updatedAt" ASC, r."id" ASC LIMIT ${limit}`)
}

export async function cleanupUploadReservations(options: { dryRun?: boolean; limit?: number } = {}, client: DbClient = db,
  storage = getStorage(), now = new Date()): Promise<{ inspected: number; cleaned: number }> {
  const candidates = await actionableUploadReservations(client, storage.bucket, now, Math.min(50, Math.max(1, options.limit ?? 25)))
  let cleaned = 0
  for (const item of candidates) {
    if (options.dryRun) continue
    const token = randomUUID()
    const row = await withTransaction(client, async tx => {
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "UploadReservation" WHERE "id"=${item.id} FOR UPDATE`)
      const current = await tx.uploadReservation.findUnique({ where: { id: item.id } })
      if (!current || current.cleanedAt || current.storageBucket !== storage.bucket || (current.leaseToken && current.leaseExpiresAt && current.leaseExpiresAt > now)) return null
      if (!['COMPLETE', 'CANCELLED', 'EXPIRED', 'CLEANING'].includes(current.state) && current.expiresAt > now) return null
      return tx.uploadReservation.update({ where: { id: item.id }, data: { ...(current.state === 'COMPLETE' ? {} : { state: 'CLEANING' }), leaseToken: token, leaseExpiresAt: new Date(now.getTime() + RESUMABLE_UPLOAD_LIMITS.partLeaseMs) } })
    })
    if (!row) continue
    try {
      const finishedParts = new Set((await client.uploadPart.findMany({ where: { uploadId: row.id, state: 'READY' }, select: { storageKey: true } })).map(p => p.storageKey))
      for (const key of row.ownedKeys) {
        // Even a lost COMPLETE acknowledgement cannot delete an accepted file:
        // the row/asset transaction is atomic and each exact key is rechecked.
        if (await client.asset.findFirst({ where: { storageBucket: storage.bucket, storageKey: key }, select: { id: true } })) continue
        // Time and an expired lease cannot prove writer quiescence. READY parts
        // and exact-key persisted settlements are authoritative evidence;
        // unknown remote/crashed writers keep their ledger and byte budget.
        if (!finishedParts.has(key) && !row.settledKeys.includes(key)) continue
        await storage.delete(key)
        // Release only this acknowledged deletion, preserving concurrent late
        // settlements. If its DB acknowledgement is lost, an idempotent retry
        // can delete again; no unknown attempt is removed from accounting.
        const pruned = await client.$executeRaw(Prisma.sql`UPDATE "UploadReservation"
          SET "ownedKeys"=array_remove("ownedKeys",${key}), "settledKeys"=array_remove("settledKeys",${key}), "updatedAt"=CURRENT_TIMESTAMP
          WHERE "id"=${row.id} AND "leaseToken"=${token}`)
        if (pruned !== 1) throw conflict('The upload cleanup lease ended. Reconciliation will retry.')
      }
      const done = await client.$queryRaw<Array<{ cleanedAt: Date | null }>>(Prisma.sql`UPDATE "UploadReservation" r
        SET "state"=CASE WHEN r."state"='COMPLETE' THEN 'COMPLETE' ELSE 'EXPIRED' END,
          "cleanedAt"=CASE WHEN NOT EXISTS (SELECT 1 FROM unnest(r."ownedKeys") AS owned(key)
            WHERE NOT EXISTS (SELECT 1 FROM "Asset" a WHERE a."storageBucket"=r."storageBucket" AND a."storageKey"=owned.key))
            THEN ${now}::timestamp ELSE NULL END,
          "leaseToken"=NULL, "leaseExpiresAt"=NULL, "updatedAt"=CURRENT_TIMESTAMP
        WHERE r."id"=${row.id} AND r."leaseToken"=${token} RETURNING r."cleanedAt"`)
      if (done[0]?.cleanedAt) cleaned++
    } catch (error) {
      await client.uploadReservation.updateMany({ where: { id: row.id, leaseToken: token }, data: { leaseToken: null, leaseExpiresAt: null } }).catch(() => undefined)
      throw error
    }
  }
  return { inspected: candidates.length, cleaned }
}

/** Worker timer checks a bounded indexed candidate before creating a durable
 * job. Restart/outage recovery repeats this check; empty queues do not acquire
 * one maintenance row/minute forever. Financial reconciliation is independent. */
export async function scheduleUploadCleanup(client: DbClient = db, now = new Date(), storage = getStorage()): Promise<boolean> {
  const candidates = await actionableUploadReservations(client, storage.bucket, now, 1)
  if (!candidates.length) return false
  await new DatabaseQueue({ client, now: () => now }).enqueue('files.cleanup', { resumableOnly: true }, { jobId: `upload-reconcile-${Math.floor(now.getTime() / 60_000)}` })
  return true
}
