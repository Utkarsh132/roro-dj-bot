import 'server-only'
import { cleanupUploadReservations } from '@/server/services/resumable-upload-service'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Prisma, RightsRecordKind } from '@/generated/prisma'
import type { SessionUser } from '@/lib/auth'
import { db, type DbClient } from '@/lib/db'
import { badRequest, conflict, notFound, toAppError } from '@/lib/errors'
import { getStorage, type StorageDriver } from '@/lib/storage'
import { buildWaveformEnvelope, decodePcm, downsamplePcmS16, probeAudio, WAVEFORM_SAMPLE_RATE } from '@/lib/audio'
import type { JobContext, JobHandlerRegistry, JobPayloads } from '@/lib/queue/types'
import { reconcileFinancialWork } from './reconciliation'
import { notifyFulfilledOrder, onPaymentSucceeded } from '@/server/services/order-service'
import { processQueuedPublishingWebhook } from '@/lib/publishing/webhook'
import { processQueuedWebhookEvent } from '@/lib/payments/webhook'
import { markTrackAudioFailed, processStoredTrackAudio, withStoredAudioSource } from '@/server/services/audio-service'
import { collectDailyStats, writeDailyStats } from '@/server/services/analytics-service'
import { generateRightsRecord } from '@/server/services/rights-service'
import { computeTrendingScore } from '@/server/services/play-service'
import { buildKeywords, indexEntity, removeFromIndex } from '@/server/services/search-service'
import { postVisibilityWhere } from '@/server/services/feed-service'

const id = z.string().min(1).max(128)
const ids = z.array(id).max(500).optional()
const audioSchema = z.object({ assetId: id, trackId: id.optional(), variants: z.array(z.enum(['preview', 'waveform'])).min(1).max(2).optional(), audioVersion: z.number().int().nonnegative().optional() }).strict()
const waveformSchema = z.object({ assetId: id, trackId: id.optional(), buckets: z.number().int().min(16).max(10_000).optional() }).strict()
const rightsSchema = z.object({ kind: z.enum(['LICENCE', 'PROJECT_COMPLETION', 'COLLABORATION', 'ROYALTY_DISTRIBUTION']), subjectId: id, requestedByUserId: id.optional() }).strict()
const analyticsSchema = z.object({ day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), scope: z.enum(['plays', 'sales', 'all']).optional() }).strict()
const cleanupSchema = z.object({ olderThanHours: z.number().int().min(24).max(24 * 365).optional(), dryRun: z.boolean().optional(), resumableOnly: z.boolean().optional() }).strict()
const trendingSchema = z.object({ windowDays: z.number().int().min(1).max(90).optional() }).strict()
const searchSchema = z.object({ entity: z.enum(['track', 'user', 'service', 'post', 'all']), ids }).strict()
const webhookSchema = z.object({ webhookEventId: id }).strict()

function checked<T>(schema: z.ZodType<T>, payload: unknown): T {
  const parsed = schema.safeParse(payload)
  if (!parsed.success) throw badRequest('The background job payload is invalid.')
  return parsed.data
}

async function transaction<T>(client: DbClient, fn: (tx: DbClient) => Promise<T>): Promise<T> {
  return '$transaction' in client ? client.$transaction(fn) : fn(client)
}

async function audioTarget(client: DbClient, assetId: string, trackId?: string) {
  const master = await client.asset.findFirst({
    where: { id: assetId, purpose: 'AUDIO_MASTER', status: { not: 'QUARANTINED' }, owner: { deletedAt: null, status: { notIn: ['SUSPENDED', 'DEACTIVATED'] } } },
    include: { owner: true },
  })
  if (!master) throw notFound('Master audio file not found.')
  const track = await client.track.findFirst({
    where: { ...(trackId ? { id: trackId } : { masterAssetId: master.id }), producerId: master.ownerId, deletedAt: null },
    include: { previewAsset: true },
  })
  if (!track) throw notFound('Track not found for this audio owner.')
  const actor: SessionUser = {
    id: master.owner.id, email: master.owner.email, emailVerifiedAt: master.owner.emailVerifiedAt,
    handle: master.owner.handle, handleDisplay: master.owner.handleDisplay, displayName: master.owner.displayName,
    role: master.owner.role, staffRole: master.owner.staffRole, status: master.owner.status,
  }
  return { master, track, actor }
}

/** Repeated jobs reuse only an attached, intact derivative of this master. */
async function currentPreviewIsIntact(target: Awaited<ReturnType<typeof audioTarget>>, storage: StorageDriver): Promise<boolean> {
  const { master, track } = target
  const preview = track.previewAsset
  if (track.masterAssetId !== master.id || master.status !== 'READY' || preview?.status !== 'READY') return false
  const meta = preview.metadata as { derivedFromAssetId?: unknown } | null
  if (meta?.derivedFromAssetId !== master.id) return false
  const object = await storage.stat(preview.storageKey)
  if (!object || object.byteSize !== preview.byteSize) return false
  const reader = (await storage.openRead(preview.storageKey, { signal: AbortSignal.timeout(45_000) })).getReader()
  const hash = createHash('sha256')
  let size = 0
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > preview.byteSize) return false
      hash.update(chunk.value)
    }
    return size === preview.byteSize && hash.digest('hex') === preview.sha256
  } finally { await reader.cancel().catch(() => undefined) }
}

async function processAudio(payload: JobPayloads['audio.process'], client: DbClient, storage: StorageDriver, context?: JobContext): Promise<void> {
  const target = await audioTarget(client, payload.assetId, payload.trackId)
  await context?.assertLease?.()
  if (payload.audioVersion !== undefined && target.track.audioVersion !== payload.audioVersion) return
  if (payload.audioVersion === undefined && target.track.masterAssetId !== target.master.id) {
    throw conflict('This historical processing request lacks a reserved upload version and needs review.')
  }
  if (payload.variants?.length === 1 && payload.variants[0] === 'waveform') {
    await waveform({ assetId: payload.assetId, trackId: target.track.id }, client, storage)
    return
  }
  if (await currentPreviewIsIntact(target, storage)) return
  try {
    await processStoredTrackAudio(target.actor, target.track.id, target.master.id, client, storage, { audioVersion: payload.audioVersion, assertLease: context?.assertLease })
  } catch (error) {
    await markTrackAudioFailed(target.actor, {
      trackId: target.track.id, masterAssetId: target.master.id, reason: toAppError(error).message, audioVersion: payload.audioVersion,
    }, client).catch(() => undefined)
    throw error
  }
}

async function waveform(payload: JobPayloads['audio.waveform'], client: DbClient, storage: StorageDriver): Promise<void> {
  const target = await audioTarget(client, payload.assetId, payload.trackId)
  const envelope = await withStoredAudioSource(target.master, storage, async (sourcePath) => {
    const metadata = await probeAudio(sourcePath)
    const pcm = await decodePcm({ sourcePath, sampleRate: WAVEFORM_SAMPLE_RATE })
    return buildWaveformEnvelope(downsamplePcmS16(pcm, payload.buckets), metadata.durationSeconds)
  })
  // A delayed job for a replaced master must not overwrite the new waveform.
  const updated = await client.track.updateMany({
    where: { id: target.track.id, producerId: target.actor.id, masterAssetId: target.master.id, deletedAt: null },
    data: { waveformPeaks: envelope as unknown as Prisma.InputJsonValue, waveformVersion: envelope.version },
  })
  if (!updated.count) throw conflict('The track master changed before its waveform could be saved.')
}

async function rights(payload: ReturnType<typeof rightsSchema.parse>, client: DbClient): Promise<void> {
  const kind: RightsRecordKind = payload.kind
  if (payload.requestedByUserId) {
    const actor = await client.user.findFirst({ where: { id: payload.requestedByUserId, deletedAt: null, status: { notIn: ['SUSPENDED', 'DEACTIVATED'] } }, select: { id: true, staffRole: true } })
    if (!actor) throw notFound('Rights record requester not found.')
    if (!actor.staffRole) {
      const allowed = kind === 'LICENCE'
        ? await client.licence.findFirst({ where: { id: payload.subjectId, OR: [{ holderId: actor.id }, { issuerId: actor.id }] }, select: { id: true } })
        : kind === 'ROYALTY_DISTRIBUTION'
          ? await client.royaltyDistribution.findFirst({ where: { id: payload.subjectId, OR: [{ allocations: { some: { userId: actor.id } } }, { work: { track: { producerId: actor.id } } }] }, select: { id: true } })
          : await client.project.findFirst({ where: { id: payload.subjectId, OR: [{ clientId: actor.id }, { providerId: actor.id }, { members: { some: { userId: actor.id } } }] }, select: { id: true } })
      if (!allowed) throw notFound('Rights record subject not found.')
    }
  }
  await generateRightsRecord(kind, kind === 'LICENCE' ? { licenceId: payload.subjectId }
    : kind === 'ROYALTY_DISTRIBUTION' ? { distributionId: payload.subjectId } : { projectId: payload.subjectId }, client)
}

async function analytics(payload: JobPayloads['analytics.aggregate'], client: DbClient): Promise<void> {
  const day = new Date(`${payload.day}T00:00:00.000Z`)
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== payload.day) throw badRequest('The analytics day is invalid.')
  const all = await collectDailyStats(day, client)
  const wanted = (metric: string) => payload.scope === 'plays' ? ['TRACK_PLAYS', 'UNIQUE_LISTENERS', 'TRACK_SAVES'].includes(metric)
    : payload.scope === 'sales' ? metric === 'ORDERS' || metric === 'LICENCES_SOLD' || metric.startsWith('REVENUE_NET_') : true
  const rows = all.filter((row) => wanted(row.metric))
  await transaction(client, async (tx) => {
    // Remove stale absolute totals in this scope, then replace in one commit.
    const metric = payload.scope === 'plays' ? { in: ['TRACK_PLAYS', 'UNIQUE_LISTENERS', 'TRACK_SAVES'] }
      : payload.scope === 'sales' ? undefined : undefined
    await tx.dailyStat.deleteMany({ where: { day,
      ...(payload.scope === 'sales' ? { OR: [{ metric: { in: ['ORDERS', 'LICENCES_SOLD'] } }, { metric: { startsWith: 'REVENUE_NET_' } }] } : metric ? { metric } : {}),
    } })
    await writeDailyStats(day, rows, tx)
  })
}

// No live or contractual asset is eligible merely because it is old. Cleanup
// is opt-in through temporary metadata and requires every domain reference to
// be absent. Failed cleanup retains a row that the next job can recover.
const unreferenced: Prisma.AssetWhereInput = {
  profileAvatar: { is: null }, profileBanner: { is: null }, rightsRecordDocs: { none: {} }, licenceFiles: { none: {} },
  trackArtwork: { none: {} }, trackMotion: { none: {} }, trackMaster: { none: {} }, trackPreview: { none: {} },
  trackStems: { none: {} }, serviceImages: { none: {} }, postMedia: { none: {} }, messageAttachments: { none: {} },
  deliverableFiles: { none: {} }, projectFiles: { none: {} }, disputeEvidence: { none: {} }, stories: { none: {} }, events: { none: {} },
}

async function cleanup(payload: JobPayloads['files.cleanup'], client: DbClient, storage: StorageDriver, now: Date): Promise<void> {
  if (payload.resumableOnly) {
    await cleanupUploadReservations({ dryRun: payload.dryRun }, client, storage, now)
    return
  }
  const before = new Date(now.getTime() - (payload.olderThanHours ?? 24 * 7) * 3_600_000)
  const where: Prisma.AssetWhereInput = {
    ...unreferenced, createdAt: { lt: before },
    purpose: { notIn: ['RIGHTS_DOCUMENT', 'LICENCE_PDF', 'DISPUTE_EVIDENCE'] },
    metadata: { path: ['temporary'], equals: true },
    status: { in: ['UPLOADING', 'FAILED', 'QUARANTINED', 'PROCESSING'] },
  }
  if (payload.dryRun) {
    await client.asset.count({ where })
    await client.downloadGrant.count({ where: { expiresAt: { lt: before }, revokedAt: null } })
    return
  }
  await client.downloadGrant.updateMany({ where: { expiresAt: { lt: before }, revokedAt: null }, data: { revokedAt: now } })
  for (;;) {
    const batch = await client.asset.findMany({ where, orderBy: { id: 'asc' }, take: 50, select: { id: true, storageKey: true, status: true } })
    if (!batch.length) break
    for (const asset of batch) {
      const claimed = await client.asset.updateMany({ where: { ...where, id: asset.id }, data: { status: 'QUARANTINED' } })
      if (!claimed.count) continue
      try {
        await storage.delete(asset.storageKey)
        await client.asset.deleteMany({ where: { ...where, id: asset.id, status: 'QUARANTINED' } })
      } catch (error) {
        await client.asset.updateMany({ where: { id: asset.id, status: 'QUARANTINED' }, data: { status: 'FAILED', processingError: 'Temporary-file cleanup failed; retry pending.' } }).catch(() => undefined)
        throw error
      }
    }
  }
}

async function trending(payload: JobPayloads['trending.recompute'], client: DbClient, now: Date): Promise<void> {
  const since = new Date(now.getTime() - (payload.windowDays ?? 7) * 86_400_000)
  let cursor: string | undefined
  for (;;) {
    const tracks = await client.track.findMany({ where: { status: 'PUBLISHED', deletedAt: null }, orderBy: { id: 'asc' }, take: 100,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}), select: { id: true },
    })
    if (!tracks.length) break
    for (const track of tracks) {
      const [plays, saves, purchases] = await Promise.all([
        client.play.findMany({ where: { trackId: track.id, isEligible: true, createdAt: { gte: since, lte: now } }, select: { listenerKey: true, createdAt: true } }),
        client.savedTrack.findMany({ where: { trackId: track.id, createdAt: { gte: since, lte: now } }, select: { createdAt: true } }),
        client.licence.findMany({ where: { trackId: track.id, status: 'ACTIVE', issuedAt: { gte: since, lte: now } }, select: { issuedAt: true } }),
      ])
      const score = computeTrendingScore({ plays: plays.map((p) => ({ listenerKey: p.listenerKey, at: p.createdAt })), saves: saves.map((s) => ({ at: s.createdAt })), purchases: purchases.map((p) => ({ at: p.issuedAt })) }, { now })
      await transaction(client, async (tx) => {
        const changed = await tx.track.updateMany({ where: { id: track.id, status: 'PUBLISHED', deletedAt: null }, data: { trendingScore: score, trendingScoreAt: now } })
        if (changed.count) await indexEntity('BEAT', track.id, tx)
      })
    }
    cursor = tracks[tracks.length - 1].id
  }
}

async function indexPost(postId: string, client: DbClient): Promise<void> {
  const post = await client.post.findFirst({ where: { id: postId, ...postVisibilityWhere(null) }, include: { author: { select: { displayName: true, handle: true } } } })
  if (!post) { await removeFromIndex(postId, client); return }
  const title = (post.body ?? '').slice(0, 120) || `${post.author.displayName}'s ${post.kind.toLowerCase().replaceAll('_', ' ')}`
  const document = { entityType: 'POST', ownerId: null, title, subtitle: post.author.displayName,
    keywords: buildKeywords([post.body?.slice(0, 500), post.author.displayName, post.author.handle, post.kind, ...post.genres, ...post.tags]),
    genres: post.genres, moods: [], location: null, popularity: post.likeCount + post.saveCount * 2, isPublic: true,
  }
  await client.searchDocument.upsert({ where: { entityId: postId }, create: { entityId: postId, ...document }, update: document })
}

async function search(payload: JobPayloads['search.index.refresh'], client: DbClient): Promise<void> {
  if (payload.entity === 'all' && payload.ids) throw badRequest('An all-entity refresh cannot use untyped entity IDs.')
  const entities = payload.entity === 'all' ? ['user', 'track', 'service', 'post'] as const : [payload.entity]
  for (const entity of entities) {
    const refresh = async (entityId: string) => entity === 'post' ? indexPost(entityId, client)
      : indexEntity(entity === 'user' ? 'PERSON' : entity === 'track' ? 'BEAT' : 'SERVICE', entityId, client)
    if (payload.ids) { for (const entityId of [...new Set(payload.ids)]) await refresh(entityId); continue }
    let cursor: string | undefined
    for (;;) {
      const options = { orderBy: { id: 'asc' as const }, take: 100, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}), select: { id: true } }
      const rows = entity === 'user' ? await client.user.findMany(options) : entity === 'track' ? await client.track.findMany(options)
        : entity === 'service' ? await client.service.findMany(options) : await client.post.findMany(options)
      if (!rows.length) break
      for (const row of rows) await refresh(row.id)
      cursor = rows[rows.length - 1].id
    }
    // Remove orphaned documents as well as refreshing surviving entities.
    const entityType = entity === 'user' ? 'PERSON' : entity === 'track' ? 'BEAT' : entity === 'service' ? 'SERVICE' : 'POST'
    let documentCursor: string | undefined
    for (;;) {
      const documents = await client.searchDocument.findMany({ where: { entityType }, orderBy: { id: 'asc' }, take: 100,
        ...(documentCursor ? { cursor: { id: documentCursor }, skip: 1 } : {}), select: { id: true, entityId: true },
      })
      if (!documents.length) break
      for (const document of documents) await refresh(document.entityId)
      documentCursor = documents[documents.length - 1].id
    }
  }
}

/** All eight formerly missing jobs execute domain work or fail explicitly. */
export function createBackgroundJobHandlers(options: { client?: DbClient; storage?: StorageDriver; now?: () => Date } = {}): JobHandlerRegistry {
  const client = options.client ?? db
  const storage = () => options.storage ?? getStorage()
  const now = options.now ?? (() => new Date())
  return {
    'audio.process': async (payload, context) => processAudio(checked(audioSchema, payload), client, storage(), context),
    'audio.waveform': async (payload) => waveform(checked(waveformSchema, payload), client, storage()),
    'rights.record.generate': async (payload) => rights(checked(rightsSchema, payload), client),
    'analytics.aggregate': async (payload) => analytics(checked(analyticsSchema, payload), client),
    'files.cleanup': async (payload) => cleanup(checked(cleanupSchema, payload), client, storage(), now()),
    'trending.recompute': async (payload) => trending(checked(trendingSchema, payload), client, now()),
    'search.index.refresh': async (payload) => search(checked(searchSchema, payload), client),
    'payments.webhook.process': async (payload, context) => {
      const result = await processQueuedWebhookEvent(checked(webhookSchema, payload).webhookEventId, { client, assertJobLease: context.assertLease })
      if (result.outcome === 'busy') throw conflict('Another payment worker owns this delivery; retry pending.')
    },
    'publishing.webhook.process': async (payload, context) => {
      const result = await processQueuedPublishingWebhook(checked(webhookSchema, payload).webhookEventId, { client, assertJobLease: context.assertLease })
      if (result.outcome === 'busy') throw conflict('Another publishing worker owns this delivery; retry pending.')
    },
    'orders.fulfill': async (payload, context) => {
      await context.assertLease?.()
      await onPaymentSucceeded(checked(z.object({ orderId: id }).strict(), payload).orderId, client)
    },
    'orders.notify': async (payload, context) => {
      await context.assertLease?.()
      await notifyFulfilledOrder(checked(z.object({ orderId: id }).strict(), payload).orderId, client)
    },
    'payments.reconcile': async (payload, context) => {
      await context.assertLease?.()
      const parsed = checked(z.object({ limit: z.number().int().min(1).max(100).optional() }).strict(), payload)
      await reconcileFinancialWork({ client, limit: parsed.limit, now: now() })
    },
  }
}
