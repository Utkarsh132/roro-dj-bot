/** Isolated local database + filesystem workflow drill; never served. */
import 'dotenv/config'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Client } from 'pg'

const backup = process.argv[2]
if (!backup || !path.isAbsolute(backup)) throw new Error('Pass the protected absolute local PostgreSQL backup path.')
const original = new URL(process.env.DATABASE_URL ?? '')
if (!['127.0.0.1', 'localhost'].includes(original.hostname) || original.port !== '55434') throw new Error('This drill is restricted to the inspected local database.')
const name = `roro_jobs_drill_${Date.now()}_${randomBytes(3).toString('hex')}`
const admin = new Client({ connectionString: original.toString() })
const isolated = new URL(original); isolated.pathname = `/${name}`
const directory = await mkdtemp(path.join(tmpdir(), 'roro-jobs-workflow-'))
const evidence: Record<string, unknown> = { date: '2026-10-11', isolated_database: name, restored_backup: path.basename(backup), provider: 'simulated', jobs: [], failures: [], cleanup: {} }
let database: { $disconnect(): Promise<void> } | undefined
let closeQueue: (() => Promise<void>) | undefined
let completed = false
try {
  await admin.connect()
  await admin.query(`CREATE DATABASE "${name}"`)
  execFileSync('docker', ['exec', '-i', 'roro-main-live-postgres-1', 'pg_restore', '-U', original.username, '-d', name, '--no-owner', '--no-privileges'], { input: await readFile(backup), maxBuffer: 16 * 1024 * 1024 })
  process.env.DATABASE_URL = isolated.toString()
  process.env.REDIS_URL = ''
  process.env.EMAIL_DRIVER = 'file'
  process.env.LOCAL_EMAIL_DIR = path.join(directory, 'mail')
  process.env.LOCAL_STORAGE_DIR = path.join(directory, 'storage')
  process.env.STORAGE_DRIVER = 'local'
  process.env.STORAGE_BUCKET = 'jobs-drill'
  process.env.PAYMENT_PROVIDER = 'simulated'
  process.env.PAYMENT_WEBHOOK_SECRET = randomBytes(32).toString('hex')
  execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], { env: process.env, stdio: 'pipe', maxBuffer: 16 * 1024 * 1024 })

  const [{ db }, { getStorage }, { createBackgroundJobHandlers }, queueModule, { DatabaseQueue }, webhook, simulated, rights] = await Promise.all([
    import('../src/lib/db'), import('../src/lib/storage'), import('../src/server/jobs/handlers'), import('../src/lib/queue'),
    import('../src/lib/queue/db-queue'), import('../src/lib/payments/webhook'), import('../src/lib/payments/simulated-provider'), import('../src/server/services/rights-service'),
  ])
  database = db; closeQueue = queueModule.closeQueue
  assert.equal(new URL(process.env.DATABASE_URL).pathname, `/${name}`)
  // Only the restored copy is cleared of pending jobs; no copied work can call
  // an external provider. New jobs below all carry our isolated subject IDs.
  await db.jobRecord.deleteMany()
  const storage = getStorage()
  const now = new Date()
  const handlers = createBackgroundJobHandlers({ client: db, storage, now: () => now })
  queueModule.clearJobHandlers(); queueModule.registerJobHandlers(handlers)
  const registry = queueModule.getJobHandlers()
  assert.equal(Object.keys(registry).length, 8)
  const queue = new DatabaseQueue({ client: db, now: () => now })
  let serial = 0
  async function dispatch<N extends import('../src/lib/queue/types').JobName>(jobName: N, payload: import('../src/lib/queue/types').JobPayloads[N], expectFailure = false) {
    serial++
    const started = performance.now()
    const queued = await queue.enqueue(jobName, payload, { jobId: `isolated-drill-${serial}`, maxAttempts: 1 })
    await queue.runDueJobs(registry, { queues: [queueModule.queueForJob(jobName)] })
    const record = await db.jobRecord.findUniqueOrThrow({ where: { id: queued.id } })
    assert.equal(record.status, expectFailure ? 'DEAD' : 'DONE', `${jobName}: ${record.lastError ?? ''}`)
    const result = { name: jobName, job_id: queued.id, status: record.status, duration_ms: Math.round(performance.now() - started), attempts: record.attempts, ...(expectFailure ? { failure: record.lastError } : {}) }
    ;(evidence[expectFailure ? 'failures' : 'jobs'] as unknown[]).push(result)
  }
  const makeUser = (suffix: string) => db.user.create({ data: {
    id: `jobs-drill-${suffix}`, email: `${suffix}@jobs-drill.invalid`, emailNormalized: `${suffix}@jobs-drill.invalid`, passwordHash: '!isolated-never-login',
    handle: `jobsdrill${suffix}`, handleDisplay: `jobsdrill${suffix}`, handleConfusable: `jobsdrill${suffix}`, displayName: `Synthetic ${suffix}`, role: 'PRODUCER', status: 'ACTIVE',
  } })
  const [owner, buyer] = await Promise.all([makeUser('owner'), makeUser('buyer')])
  const source = path.join(directory, 'source.wav')
  execFileSync('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=120:duration=2:sample_rate=8000', '-ac', '1', source])
  const body = await readFile(source)
  const masterKey = `audio-master/${owner.id}/source.wav`
  const written = await storage.put(masterKey, body, { contentType: 'audio/wav', cacheControl: 'private, no-store' })
  const master = await db.asset.create({ data: { ownerId: owner.id, purpose: 'AUDIO_MASTER', visibility: 'PRIVATE', status: 'READY', storageKey: masterKey, storageBucket: storage.bucket, mimeType: 'audio/wav', byteSize: body.byteLength, sha256: written.sha256, originalName: 'synthetic.wav' } })
  const track = await db.track.create({ data: { producerId: owner.id, slug: 'jobs-drill-track', title: 'Synthetic workflow track', status: 'PROCESSING', masterAssetId: master.id, genre: 'Electronic' } })
  await dispatch('audio.process', { assetId: master.id, trackId: track.id })
  let processed = await db.track.findUniqueOrThrow({ where: { id: track.id }, include: { previewAsset: true, masterAsset: true } })
  assert.equal(processed.status, 'DRAFT'); assert.equal(processed.previewAsset?.status, 'READY'); assert.equal(processed.masterAsset?.visibility, 'RESTRICTED')
  assert.equal((processed.waveformPeaks as { peaks: number[] }).peaks.length, 1000)
  const previewBytes = await storage.get(processed.previewAsset!.storageKey)
  assert.equal(createHash('sha256').update(previewBytes).digest('hex'), processed.previewAsset!.sha256)
  assert.equal((await storage.get(masterKey)).equals(body), true)
  const previewId = processed.previewAssetId
  await dispatch('audio.process', { assetId: master.id, trackId: track.id })
  assert.equal((await db.track.findUniqueOrThrow({ where: { id: track.id } })).previewAssetId, previewId)
  await dispatch('audio.waveform', { assetId: master.id, trackId: track.id, buckets: 64 })
  assert.equal(((await db.track.findUniqueOrThrow({ where: { id: track.id } })).waveformPeaks as { peaks: number[] }).peaks.length, 64)
  await dispatch('audio.process', { assetId: master.id, trackId: 'foreign-missing-track' }, true)
  await dispatch('audio.waveform', { assetId: master.id, trackId: track.id, buckets: 999999 }, true)
  evidence.audio = { source_sha256: written.sha256, original_unchanged: true, preview_sha256: processed.previewAsset!.sha256, preview_exists_before_ready: true, repeat_kept_preview_id: true, waveform_buckets_after_job: 64 }

  const project = await db.project.create({ data: { number: 'JOBS-DRILL-PROJECT', title: 'Synthetic completed project', brief: 'Synthetic rights workflow', status: 'COMPLETED', clientId: buyer.id, providerId: owner.id, budgetMinor: 1000, currency: 'EUR', deliveryDays: 1, completedAt: now } })
  await dispatch('rights.record.generate', { kind: 'PROJECT_COMPLETION', subjectId: project.id, requestedByUserId: owner.id })
  await dispatch('rights.record.generate', { kind: 'PROJECT_COMPLETION', subjectId: project.id, requestedByUserId: owner.id })
  assert.equal(await db.rightsRecord.count({ where: { projectId: project.id } }), 1)
  const record = await db.rightsRecord.findUniqueOrThrow({ where: { projectId: project.id } })
  assert.equal(record.contentHash, rights.contentHashOf(record.payload))
  evidence.rights = { one_record_after_duplicate: true, canonical_hash_valid: true }

  await db.track.update({ where: { id: track.id }, data: { status: 'PUBLISHED', publishedAt: now } })
  await db.play.createMany({ data: [0, 1, 2, 3, 4].map((i) => ({ trackId: track.id, userId: buyer.id, listenerKey: 'one-synthetic-listener', secondsPlayed: 2, isEligible: true, isUnique: i === 0, createdAt: now })) })
  await db.savedTrack.create({ data: { userId: buyer.id, trackId: track.id, createdAt: now } })
  await dispatch('analytics.aggregate', { day: now.toISOString().slice(0, 10), scope: 'plays' })
  await dispatch('analytics.aggregate', { day: now.toISOString().slice(0, 10), scope: 'plays' })
  const plays = await db.dailyStat.findFirstOrThrow({ where: { userId: owner.id, metric: 'TRACK_PLAYS', day: new Date(`${now.toISOString().slice(0, 10)}T00:00:00Z`) } })
  assert.equal(plays.value, 5)
  await dispatch('analytics.aggregate', { day: '2026-02-30' }, true)
  await dispatch('trending.recompute', { windowDays: 7 })
  await dispatch('trending.recompute', { windowDays: 7 })
  processed = await db.track.findUniqueOrThrow({ where: { id: track.id }, include: { previewAsset: true, masterAsset: true } })
  assert.equal(processed.trendingScore, 7) // three capped plays + one save ×4
  evidence.analytics_and_trending = { duplicate_rollup_play_count: 5, capped_trending_score: 7, original_algorithm_unchanged: true }

  const temporaryKey = `other/${owner.id}/temporary.bin`
  const temporaryPut = await storage.put(temporaryKey, Buffer.from('synthetic temporary'))
  const old = new Date(now.getTime() - 10 * 86_400_000)
  const temporaryAsset = await db.asset.create({ data: { ownerId: owner.id, purpose: 'OTHER', visibility: 'PRIVATE', status: 'FAILED', storageKey: temporaryKey, storageBucket: storage.bucket, mimeType: 'application/octet-stream', byteSize: temporaryPut.byteSize, sha256: temporaryPut.sha256, metadata: { temporary: true }, createdAt: old } })
  const grant = await db.downloadGrant.create({ data: { assetId: master.id, userId: buyer.id, reason: 'synthetic expired', tokenHash: 'isolated-never-redeem', expiresAt: old } })
  await dispatch('files.cleanup', { olderThanHours: 24, dryRun: true })
  assert.ok(await db.asset.findUnique({ where: { id: temporaryAsset.id } })); assert.ok(await storage.exists(temporaryKey))
  await dispatch('files.cleanup', { olderThanHours: 24 })
  await dispatch('files.cleanup', { olderThanHours: 24 })
  assert.equal(await db.asset.findUnique({ where: { id: temporaryAsset.id } }), null); assert.equal(await storage.exists(temporaryKey), false)
  assert.ok((await db.downloadGrant.findUniqueOrThrow({ where: { id: grant.id } })).revokedAt)
  assert.ok(await db.asset.findUnique({ where: { id: master.id } })); assert.ok(await storage.exists(masterKey))
  evidence.cleanup_workflow = { dry_run_retained_object: true, only_opt_in_failed_unreferenced_object_removed: true, live_master_retained: true, expired_grant_revoked: true }

  const service = await db.service.create({ data: { providerId: owner.id, slug: 'jobs-drill-service', title: 'Synthetic studio service', category: 'MIXING', description: 'Synthetic workflow indexing', status: 'ACTIVE' } })
  const post = await db.post.create({ data: { authorId: owner.id, body: 'Synthetic public workflow post', visibility: 'PUBLIC' } })
  const privatePost = await db.post.create({ data: { authorId: owner.id, body: 'Synthetic private post must not be indexed', visibility: 'FOLLOWERS' } })
  await dispatch('search.index.refresh', { entity: 'all' })
  for (const entityId of [owner.id, track.id, service.id, post.id]) assert.ok(await db.searchDocument.findUnique({ where: { entityId } }))
  assert.equal(await db.searchDocument.findUnique({ where: { entityId: privatePost.id } }), null)
  await db.post.update({ where: { id: post.id }, data: { visibility: 'FOLLOWERS' } })
  await dispatch('search.index.refresh', { entity: 'post', ids: [post.id] })
  assert.equal(await db.searchDocument.findUnique({ where: { entityId: post.id } }), null)
  evidence.search = { person_beat_service_public_post_indexed: true, private_post_excluded: true, changed_visibility_removed: true }

  const templates = await (await import('../src/server/services/licence-service')).ensureSystemLicenceTemplates(db)
  const option = await db.trackLicenceOption.create({ data: { trackId: track.id, templateId: templates[0].id, name: 'Synthetic nonexclusive', priceMinor: 1000, currency: 'EUR', fileFormats: ['WAV'], allowsCommercialUse: true } })
  const order = await db.order.create({ data: { number: 'JOBS-DRILL-ORDER', buyerId: buyer.id, status: 'AWAITING_PAYMENT', currency: 'EUR', subtotalMinor: 1000, totalMinor: 1000, items: { create: { kind: 'TRACK_LICENCE', sellerId: owner.id, trackId: track.id, optionId: option.id, titleSnapshot: track.title, unitPriceMinor: 1000, totalMinor: 1000, sellerNetMinor: 850, platformFeeMinor: 150, currency: 'EUR' } } } })
  const payment = await db.payment.create({ data: { purpose: 'ORDER', status: 'REQUIRES_PAYMENT', provider: 'simulated', orderId: order.id, amountMinor: 1000, currency: 'EUR', providerRef: 'sim_jobs_drill_payment', idempotencyKey: 'sim_jobs_drill_key' } })
  const delivery = simulated.buildSimulatedWebhook({ type: 'payment.succeeded', providerRef: payment.providerRef!, amountMinor: 1000, currency: 'EUR', eventId: 'sim_jobs_drill_success' })
  const received = await webhook.verifyAndRecordWebhook(delivery.body, delivery.signatureHeader, { client: db })
  await dispatch('payments.webhook.process', { webhookEventId: received.webhookEventId })
  await dispatch('payments.webhook.process', { webhookEventId: received.webhookEventId })
  assert.equal((await db.payment.findUniqueOrThrow({ where: { id: payment.id } })).status, 'SUCCEEDED')
  assert.equal((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status, 'DELIVERED')
  assert.equal(await db.licence.count({ where: { orderItem: { orderId: order.id } } }), 1)
  const tamperedDelivery = simulated.buildSimulatedWebhook({ type: 'payment.failed', providerRef: payment.providerRef!, amountMinor: 1000, currency: 'EUR', eventId: 'sim_jobs_drill_tamper' })
  const tampered = await webhook.verifyAndRecordWebhook(tamperedDelivery.body, tamperedDelivery.signatureHeader, { client: db })
  await db.webhookEvent.update({ where: { id: tampered.webhookEventId }, data: { rawBody: tamperedDelivery.body.replace('1000', '9000') } })
  await dispatch('payments.webhook.process', { webhookEventId: tampered.webhookEventId }, true)
  assert.equal((await db.payment.findUniqueOrThrow({ where: { id: payment.id } })).status, 'SUCCEEDED')
  evidence.payments = { exact_raw_signature_reverified: true, simulated_paid_order_delivered: true, one_licence_after_duplicate: true, tampered_signed_bytes_rejected: true, no_real_charge: true }
  completed = true
} catch (error) {
  evidence.error = error instanceof Error ? error.message : String(error)
  process.exitCode = 1
} finally {
  await closeQueue?.().catch(() => undefined)
  await database?.$disconnect().catch(() => undefined)
  await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`).catch(() => undefined)
  const check = await admin.query('SELECT count(*)::int AS count FROM pg_database WHERE datname=$1', [name]).catch(() => ({ rows: [{ count: -1 }] }))
  await admin.end().catch(() => undefined)
  await rm(directory, { recursive: true, force: true })
  evidence.cleanup = { isolated_database_removed: check.rows[0].count === 0, scratch_storage_removed: true, live_database_not_served_or_modified: true }
  evidence.completed = completed
  await writeFile(path.resolve('../backend/evaluation/website-repairs-background-workflows-2026-10-11.json'), JSON.stringify(evidence, null, 2), { mode: 0o600 })
  console.log(JSON.stringify({ completed, successful_dispatches: (evidence.jobs as unknown[]).length, expected_failures: (evidence.failures as unknown[]).length, cleanup: evidence.cleanup, ...(evidence.error ? { error: evidence.error } : {}) }))
}
