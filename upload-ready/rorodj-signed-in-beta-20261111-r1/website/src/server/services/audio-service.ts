import 'server-only'
import { mkdtemp, open, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Track } from '../../generated/prisma'
import type { SessionUser } from '../../lib/auth'
import { db, Prisma, type DbClient } from '../../lib/db'
import { conflict, internal, notFound, preconditionFailed } from '../../lib/errors'
import { processAudioUpload } from '../../lib/audio'
import type { ProcessAudioResult } from '../../lib/audio/types'
import { DatabaseQueue } from '../../lib/queue/db-queue'
import { getEnv } from '../../lib/env'
import { getStorage, storageKeyFor, type StorageDriver } from '../../lib/storage'

/**
 * Attaching audio to a track.
 *
 * The master and the preview are two different assets with two different
 * visibilities, and that split is the product rule: the public plays the
 * preview, while the master stays RESTRICTED and is only ever reachable through
 * a signed download grant. This service is the only place that creates the
 * preview, so there is no path that publishes a master by accident.
 */

export interface AttachTrackAudioInput {
  trackId: string
  /** The already-uploaded master asset, owned by the actor. */
  masterAssetId: string
  /** Absolute path of the master on the processing node. Read-only. */
  sourcePath: string
  /** Absolute path the generated preview is written to. */
  previewOutputPath: string
  /** Where the storage layer will keep the preview. */
  previewStorageKey: string
  previewStorageBucket?: string
  previewOriginalName?: string | null
  audioVersion?: number
  assertLease?: () => Promise<void>
}

export interface AttachTrackAudioResult {
  track: Track
  previewAssetId: string
  durationSeconds: number
  processing: ProcessAudioResult
}

/** Audio may be attached while a track is still being prepared, not after. */
const ATTACHABLE_STATUSES = ['DRAFT', 'PROCESSING', 'PUBLISHED', 'UNLISTED'] as const

export async function attachTrackAudio(
  actor: SessionUser,
  input: AttachTrackAudioInput,
  client: DbClient = db,
  storage: StorageDriver = getStorage(),
): Promise<AttachTrackAudioResult> {
  // Ownership is a query predicate, so this can never load someone else's row
  // and then decide about it in JavaScript.
  const track = await client.track.findFirst({
    where: { id: input.trackId, producerId: actor.id, deletedAt: null },
    select: { id: true, status: true, audioVersion: true, masterAssetId: true },
  })
  if (!track) throw notFound('Track not found.')

  const expectedVersion = input.audioVersion ?? track.audioVersion
  if (track.audioVersion !== expectedVersion) throw conflict('A newer upload has replaced this processing request.')
  await input.assertLease?.()

  if (!(ATTACHABLE_STATUSES as readonly string[]).includes(track.status)) {
    throw preconditionFailed('Audio cannot be attached to this track in its current state.')
  }

  const master = await client.asset.findFirst({
    where: {
      id: input.masterAssetId,
      ownerId: actor.id,
      purpose: 'AUDIO_MASTER',
      status: { not: 'QUARANTINED' },
    },
    select: { id: true, sha256: true, mimeType: true, storageBucket: true },
  })
  if (!master) throw notFound('Master audio file not found.')

  // Decoding is slow and must not hold a transaction open, so it happens first
  // and the database work below is short.
  const processing = await processAudioUpload({
    sourcePath: input.sourcePath,
    previewOutputPath: input.previewOutputPath,
    originalName: input.previewOriginalName ?? null,
  })

  if (!processing.preview) {
    throw internal('No preview was produced for this track.')
  }

  // The row was written when the upload started; if the bytes on disk hash
  // differently, the file behind the asset is not the file we accepted.
  if (master.sha256 && master.sha256 !== processing.master.sha256) {
    throw conflict('The uploaded master no longer matches its recorded checksum.', {
      assetId: master.id,
    })
  }

  const preview = processing.preview
  const waveform = processing.waveform as unknown as Prisma.InputJsonValue

  // Reserve a non-ready row before writing bytes. A unique storage key belongs
  // to exactly this attempt; neither a reader nor a failed retry can mistake
  // an unfinished derivative for playable audio.
  const previewAsset = await client.asset.create({
      data: {
        ownerId: actor.id,
        purpose: 'AUDIO_PREVIEW',
        // The preview is the public artefact; nothing else about a track's
        // audio is ever PUBLIC.
        visibility: 'PUBLIC',
        status: 'PROCESSING',
        storageKey: input.previewStorageKey,
        storageBucket: storage.bucket,
        mimeType: preview.mimeType,
        byteSize: preview.byteSize,
        sha256: preview.sha256,
        originalName: input.previewOriginalName ?? null,
        durationSeconds: preview.durationSeconds,
        metadata: {
          codec: preview.codec,
          bitrateBps: preview.bitrateBps,
          derivedFromAssetId: master.id,
          temporary: true,
        } satisfies Prisma.InputJsonObject,
      },
      select: { id: true },
  })

  let result: { track: Track; previewAssetId: string }
  try {
    const stored = await storage.put(input.previewStorageKey, await readFile(input.previewOutputPath), {
      contentType: preview.mimeType,
      cacheControl: 'public, max-age=31536000, immutable',
    })
    const confirmed = await storage.stat(input.previewStorageKey)
    if (stored.sha256 !== preview.sha256 || stored.byteSize !== preview.byteSize
      || !confirmed || confirmed.byteSize !== preview.byteSize || stored.bucket !== storage.bucket) {
      throw internal('The generated preview could not be verified in storage.')
    }

    result = await runInTransaction(client, async (tx) => {
    // A producer can edit or remove the track while FFmpeg is running. Re-read
    // it in the commit, so this attempt cannot restore a stale publication.
    const current = await tx.track.findFirst({
      where: { id: track.id, producerId: actor.id, deletedAt: null },
      select: { id: true, status: true, audioVersion: true, masterAssetId: true },
    })
    if (!current || !(ATTACHABLE_STATUSES as readonly string[]).includes(current.status)) {
      throw conflict('The track changed while its audio was being processed. Please try again.')
    }
    const currentMaster = await tx.asset.findFirst({
      where: { id: master.id, ownerId: actor.id, purpose: 'AUDIO_MASTER', status: { not: 'QUARANTINED' } },
      select: { sha256: true },
    })
    if (!currentMaster || currentMaster.sha256 !== processing.master.sha256) {
      throw conflict('The uploaded master changed while it was being processed.')
    }
    await input.assertLease?.()
    const reservation = await tx.track.updateMany({
      where: { id: track.id, producerId: actor.id, deletedAt: null, audioVersion: expectedVersion,
        masterAssetId: track.masterAssetId },
      data: { audioVersion: expectedVersion },
    })
    if (reservation.count !== 1) throw conflict('A newer audio upload won before this preview could be finalized.')
    await tx.asset.update({ where: { id: previewAsset.id }, data: {
      status: 'READY', processingError: null,
      metadata: { codec: preview.codec, bitrateBps: preview.bitrateBps, derivedFromAssetId: master.id },
    } })

    await tx.asset.update({
      where: { id: master.id },
      data: {
        // Masters are entitlement-gated downloads, never public streams.
        visibility: 'RESTRICTED',
        status: 'READY',
        sha256: processing.master.sha256,
        byteSize: processing.master.byteSize,
        durationSeconds: processing.durationSeconds,
        processingError: null,
        metadata: {
          codec: processing.master.metadata.codec,
          sampleRate: processing.master.metadata.sampleRate,
          channels: processing.master.metadata.channels,
          bitrateBps: processing.master.metadata.bitrateBps,
          formatName: processing.master.metadata.formatName,
        } satisfies Prisma.InputJsonObject,
      },
    })

    const updated = await tx.track.update({
      where: { id: track.id },
      data: {
        masterAssetId: master.id,
        previewAssetId: previewAsset.id,
        durationSeconds: processing.durationSeconds,
        waveformPeaks: waveform,
        waveformVersion: processing.waveform.version,
        // Processing is finished; publishing stays an explicit producer action.
        status: current.status === 'PROCESSING' ? 'DRAFT' : current.status,
      },
    })

    return { track: updated, previewAssetId: previewAsset.id }
    })
  } catch (error: unknown) {
    // A lost commit acknowledgement is ambiguous: this row may already be
    // READY and attached. Delete bytes only after a confirmed, owned transition
    // from non-ready to FAILED. Unknown database outcomes preserve the object
    // for readback/retry; they must never break an accepted preview.
    const failed = await client.asset.updateMany({
      where: { id: previewAsset.id, ownerId: actor.id, storageKey: input.previewStorageKey, status: 'PROCESSING' },
      data: { status: 'FAILED', processingError: 'Preview storage or finalization failed. Please retry.' },
    }).catch(() => null)
    if (failed?.count === 1) await storage.delete(input.previewStorageKey).catch(() => undefined)
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw conflict('A preview already exists at that storage location.', { error })
    }
    throw error
  }

  return {
    track: result.track,
    previewAssetId: result.previewAssetId,
    durationSeconds: processing.durationSeconds,
    processing,
  }
}

/** Ownership, upload version and durable work commit together. No FFmpeg in a request. */
export async function queueTrackAudio(actor: SessionUser, trackId: string, masterAssetId: string,
  client: DbClient = db): Promise<{ jobId: string; audioVersion: number }> {
  return runInTransaction(client, async (tx) => {
    const [track, master] = await Promise.all([
      tx.track.findFirst({ where: { id: trackId, producerId: actor.id, deletedAt: null }, select: { id: true, audioVersion: true, status: true } }),
      tx.asset.findFirst({ where: { id: masterAssetId, ownerId: actor.id, purpose: 'AUDIO_MASTER', status: { not: 'QUARANTINED' } }, select: { id: true } }),
    ])
    if (!track || !master) throw notFound('Track or uploaded master not found.')
    if (!(ATTACHABLE_STATUSES as readonly string[]).includes(track.status)) throw preconditionFailed('Audio cannot be processed for this track.')
    const version = track.audioVersion + 1
    const claimed = await tx.track.updateMany({ where: { id: track.id, producerId: actor.id, audioVersion: track.audioVersion },
      data: { audioVersion: version, ...(track.status === 'DRAFT' ? { status: 'PROCESSING' } : {}) } })
    if (!claimed.count) throw conflict('This track changed. Please retry your upload.')
    const job = await new DatabaseQueue({ client: tx }).enqueue('audio.process',
      { assetId: master.id, trackId: track.id, audioVersion: version },
      { jobId: `audio-${track.id}-${version}` })
    return { jobId: job.id, audioVersion: version }
  })
}

/** One pipeline for the website action and queued audio job. */
export async function processStoredTrackAudio(
  actor: SessionUser,
  trackId: string,
  masterAssetId: string,
  client: DbClient = db,
  storage: StorageDriver = getStorage(),
  options: { audioVersion?: number; assertLease?: () => Promise<void> } = {},
): Promise<AttachTrackAudioResult> {
  await options.assertLease?.()
  const master = await client.asset.findFirst({
    where: { id: masterAssetId, ownerId: actor.id, purpose: 'AUDIO_MASTER', status: { not: 'QUARANTINED' } },
    select: { id: true, storageKey: true, originalName: true, byteSize: true },
  })
  if (!master) throw notFound('Master audio file not found.')
  return withStoredAudioSource(master, storage, async (sourcePath, scratch) => {
    return await attachTrackAudio(actor, {
      trackId, masterAssetId: master.id, sourcePath,
      previewOutputPath: path.join(scratch, 'preview.m4a'),
      previewStorageKey: storageKeyFor('AUDIO_PREVIEW', actor.id, 'preview.m4a'),
      previewOriginalName: master.originalName, ...options,
    }, client, storage)
  })
}

/** Stream an exact, bounded stored object to private scratch space. */
export async function withStoredAudioSource<T>(
  master: { storageKey: string; byteSize: number },
  storage: StorageDriver,
  process: (sourcePath: string, scratch: string) => Promise<T>,
): Promise<T> {
  const object = await storage.stat(master.storageKey)
  const limit = getEnv().media.maxAudioBytes
  if (!object || object.byteSize !== master.byteSize || object.byteSize <= 0 || object.byteSize > limit) {
    throw preconditionFailed('The stored master is missing or exceeds the audio upload limit.')
  }
  const scratch = await mkdtemp(path.join(tmpdir(), 'roro-audio-'))
  try {
    const sourcePath = path.join(scratch, 'master.bin')
    const source = await storage.openRead(master.storageKey, { signal: AbortSignal.timeout(45_000) })
    const reader = source.getReader()
    const file = await open(sourcePath, 'wx', 0o600)
    let received = 0
    try {
      for (;;) {
        const chunk = await reader.read()
        if (chunk.done) break
        received += chunk.value.byteLength
        if (received > limit || received > object.byteSize) {
          throw conflict('The stored master changed while it was being read.')
        }
        await file.writeFile(chunk.value)
      }
      if (received !== object.byteSize) throw conflict('The stored master was truncated while being read.')
    } finally {
      await reader.cancel().catch(() => undefined)
      await file.close()
    }
    return await process(sourcePath, scratch)
  } finally {
    await rm(scratch, { recursive: true, force: true }).catch(() => undefined)
  }
}

export interface MarkTrackAudioFailedInput {
  trackId: string
  masterAssetId: string
  /** Safe to show the producer: why their upload could not be processed. */
  reason: string
  audioVersion?: number
}

/**
 * Record a failed processing run. The failure is written to the asset rather
 * than swallowed, so the producer sees why their upload did not become a track
 * instead of staring at a spinner.
 */
export async function markTrackAudioFailed(
  actor: SessionUser,
  input: MarkTrackAudioFailedInput,
  client: DbClient = db,
): Promise<void> {
  const track = await client.track.findFirst({
    where: { id: input.trackId, producerId: actor.id, deletedAt: null, ...(input.audioVersion === undefined ? {} : { audioVersion: input.audioVersion }) },
    select: { id: true, status: true, masterAssetId: true, previewAsset: { select: { status: true } } },
  })
  if (!track) throw notFound('Track not found.')

  await runInTransaction(client, async (tx) => {
    await tx.asset.updateMany({
      where: { id: input.masterAssetId, ownerId: actor.id, purpose: 'AUDIO_MASTER' },
      data: {
        // A failed replacement must not invalidate an already playable track.
        status: track.masterAssetId === input.masterAssetId && track.previewAsset?.status === 'READY' ? 'READY' : 'FAILED',
        processingError: input.reason.slice(0, 500),
      },
    })
    await tx.track.updateMany({
      where: { id: track.id, ...(input.audioVersion === undefined ? {} : { audioVersion: input.audioVersion }) },
      data: { status: track.status === 'PROCESSING' ? 'DRAFT' : track.status },
    })
  })
}

/**
 * Run `fn` in a transaction, or inline when the caller already handed us one —
 * Prisma has no nested transactions, and a service must compose inside its
 * caller's unit of work.
 */
function runInTransaction<T>(client: DbClient, fn: (tx: DbClient) => Promise<T>): Promise<T> {
  return '$transaction' in client ? client.$transaction((tx) => fn(tx)) : fn(client)
}
