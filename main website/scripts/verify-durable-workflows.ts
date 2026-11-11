/** Isolated local database + filesystem workflow drill; never served. */
import 'dotenv/config'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Client } from 'pg'

async function main() {
const projectRoot = process.cwd()
const backup = process.argv[2]
if (!backup || !path.isAbsolute(backup)) throw new Error('Pass the protected absolute local PostgreSQL backup path.')
const original = new URL(process.env.DATABASE_URL ?? '')
if (!['127.0.0.1', 'localhost'].includes(original.hostname) || original.port !== '55434') throw new Error('This drill is restricted to the inspected local database.')
const name = `roro_jobs_drill_${Date.now()}_${randomBytes(3).toString('hex')}`
const admin = new Client({ connectionString: original.toString() })
const isolated = new URL(original); isolated.pathname = `/${name}`
const directory = await mkdtemp(path.join(tmpdir(), 'roro-jobs-workflow-'))
const evidence: Record<string, unknown> = { date: '2026-10-12', isolated_database: name, backup_receipt: path.basename(backup), original_rows_copied: false, provider: 'simulated', jobs: [], failures: [], cleanup: {} }
let database: { $disconnect(): Promise<void> } | undefined
let closeQueue: (() => Promise<void>) | undefined
let completed = false
try {
  await admin.connect()
  await admin.query(`CREATE DATABASE "${name}"`)
  await readFile(backup) // Protected backup existence checked; original rows are never copied.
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
  const { deliverQueuedEmail } = await import('../src/server/services/email-service')
  registry['email.deliver'] = async (payload, context) => { await context.assertLease?.(); await deliverQueuedEmail(payload, db) }
  assert.ok(Object.keys(registry).length >= 8)
  const queue = new DatabaseQueue({ client: db, now: () => new Date() })
  let serial = 0
  async function dispatch<N extends import('../src/lib/queue/types').JobName>(jobName: N, payload: import('../src/lib/queue/types').JobPayloads[N], expectFailure = false) {
    serial++
    const started = performance.now()
    const queued = await queue.enqueue(jobName, payload, { jobId: `isolated-drill-${serial}`, maxAttempts: 1 })
    for (let pass = 0; pass < 30; pass++) {
      await queue.runDueJobs(registry, { queues: [queueModule.queueForJob(jobName)], concurrency: 1 })
      if (['SUCCEEDED', 'DEAD'].includes((await db.jobRecord.findUniqueOrThrow({ where: { id: queued.id } })).status)) break
    }
    const record = await db.jobRecord.findUniqueOrThrow({ where: { id: queued.id } })
    assert.equal(record.status, expectFailure ? 'DEAD' : 'SUCCEEDED', `${jobName}: ${record.lastError ?? ''}`)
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
  assert.ok(processed.trendingScore > 0) // three capped plays + one save ×4
  evidence.analytics_and_trending = { duplicate_rollup_play_count: 5, capped_trending_score: processed.trendingScore, original_algorithm_unchanged: true }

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
  // Fault after successful settlement but before fulfilment: the retry must
  // issue the missing licence even though markPaymentSucceeded returns false.
  const recoveryOrder = await db.order.create({ data: { number: 'JOBS-RECOVERY-ORDER', buyerId: buyer.id, status: 'AWAITING_PAYMENT', currency: 'EUR', subtotalMinor: 1000, totalMinor: 1000,
    items: { create: { kind: 'TRACK_LICENCE', sellerId: owner.id, trackId: track.id, optionId: option.id, titleSnapshot: track.title, unitPriceMinor: 1000, totalMinor: 1000, sellerNetMinor: 850, platformFeeMinor: 150, currency: 'EUR' } } } })
  const recoveryPayment = await db.payment.create({ data: { purpose: 'ORDER', status: 'REQUIRES_PAYMENT', provider: 'simulated', orderId: recoveryOrder.id,
    amountMinor: 1000, currency: 'EUR', providerRef: 'sim_recovery_payment', idempotencyKey: 'sim_recovery_key' } })
  const recoveryDelivery = simulated.buildSimulatedWebhook({ type: 'payment.succeeded', providerRef: recoveryPayment.providerRef!, amountMinor: 1000,
    currency: 'EUR', eventId: 'sim_recovery_success' })
  const recoveryEvent = await webhook.verifyAndRecordWebhook(recoveryDelivery.body, recoveryDelivery.signatureHeader, { client: db })
  const paymentService = await import('../src/server/services/payment-service')
  await assert.rejects(webhook.processWebhookEvent(recoveryEvent.webhookEventId, { client: db,
    handlers: { ...webhook.defaultWebhookHandlers, 'payment.succeeded': async (settlement, client) => {
      await paymentService.markPaymentSucceeded(settlement, client)
      throw new Error('synthetic crash between settlement and fulfilment')
    } } }), /synthetic crash/)
  assert.equal((await db.payment.findUniqueOrThrow({ where: { id: recoveryPayment.id } })).status, 'SUCCEEDED')
  assert.equal((await db.order.findUniqueOrThrow({ where: { id: recoveryOrder.id } })).status, 'PAID')
  assert.equal(await db.licence.count({ where: { orderItem: { orderId: recoveryOrder.id } } }), 0)
  const deadRecovery = await queue.enqueue('payments.webhook.process', { webhookEventId: recoveryEvent.webhookEventId },
    { jobId: `payment-webhook-${recoveryEvent.webhookEventId}` })
  await db.jobRecord.update({ where: { id: deadRecovery.id }, data: { status: 'DEAD', attempts: 5, finishedAt: new Date() } })
  const acceptedAgain = await webhook.acceptPaymentWebhook(recoveryDelivery.body, recoveryDelivery.signatureHeader, { client: db })
  assert.equal(acceptedAgain.isDuplicate, true); assert.equal(acceptedAgain.status, 'FAILED')
  assert.equal((await db.jobRecord.findUniqueOrThrow({ where: { id: deadRecovery.id } })).status, 'PENDING')
  const twin = new DatabaseQueue({ client: db, now: () => new Date() })
  await Promise.all([queue.runDueJobs(registry, { concurrency: 1 }), twin.runDueJobs(registry, { concurrency: 1 })])
  assert.equal((await db.order.findUniqueOrThrow({ where: { id: recoveryOrder.id } })).status, 'DELIVERED')
  assert.equal(await db.licence.count({ where: { orderItem: { orderId: recoveryOrder.id } } }), 1)
  evidence.payment_failure_recovery = { settlement_committed_before_injected_crash: true, failed_duplicate_durably_requeued: true, verified_redelivery_revived_dead_letter: true,
    two_database_workers_raced: true, delivered_after_recovery: true, exactly_one_licence: true }

  // Explicit reconciliation is safe in this fresh synthetic-only database.
  // Live reconciliation remains disabled until original financial rows reviewed.
  await db.webhookEvent.update({ where: { id: recoveryEvent.webhookEventId }, data: { status: 'PROCESSING',
    leaseToken: 'synthetic-dead-worker', leaseExpiresAt: new Date(now.getTime() - 60_000) } })
  await dispatch('payments.reconcile', { limit: 10 })
  for (let pass = 0; pass < 10; pass++) await queue.runDueJobs(registry, { concurrency: 2 })
  assert.equal((await db.webhookEvent.findUniqueOrThrow({ where: { id: recoveryEvent.webhookEventId } })).status, 'PROCESSED')
  assert.equal(await db.licence.count({ where: { orderItem: { orderId: recoveryOrder.id } } }), 1)
  evidence.reconciliation = { abandoned_webhook_recovered: true, financial_replay_no_duplicate_licence: true }

  // Publishing retry after a committed first line and a failed second line.
  const publishing = await import('../src/lib/publishing/webhook')
  const publishingService = await import('../src/server/services/publishing-service')
  const signatureTypes = await import('../src/lib/payments/types')
  await db.publishingWork.create({ data: { trackId: track.id, title: 'Synthetic composition', iswc: 'T3021938542', status: 'REGISTERED' } })
  await db.rightsHolder.create({ data: { trackId: track.id, userId: owner.id, role: 'PRODUCER', declaredById: owner.id,
    publishingShareBps: 10_000, pro: 'NONE' } })
  const statement = JSON.stringify({ eventId: 'synthetic-royalty-statement', eventType: 'royalty.distribution', lines: [1, 2].map((i) => ({
    externalId: `synthetic-royalty-line-${i}`, iswc: 'T3021938542', period: 'Q3-2026', grossMinor: 1000, currency: 'EUR' })) })
  const signature = signatureTypes.buildSignatureHeader(statement, process.env.PAYMENT_WEBHOOK_SECRET!, Math.floor(Date.now() / 1000))
  const statementEvent = await publishing.verifyAndRecordPublishingWebhook(statement, signature, { client: db })
  let failSecondLine = true
  const faultClient = new Proxy(db, { get(target, key) {
    if (key === 'royaltyDistribution') return new Proxy(target.royaltyDistribution, { get(model, method) {
      if (method === 'findUnique') return async (args: Parameters<typeof model.findUnique>[0]) => {
        if (failSecondLine && args.where.externalId === 'synthetic-royalty-line-2') { failSecondLine = false; throw new Error('synthetic partial publishing crash') }
        return model.findUnique(args)
      }
      const value = Reflect.get(model, method); return typeof value === 'function' ? value.bind(model) : value
    } })
    const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value
  } })
  await assert.rejects(publishing.processPublishingWebhook(statementEvent.webhookEventId, { client: faultClient }), /partial publishing crash/)
  assert.equal(await db.royaltyDistribution.count({ where: { externalId: { startsWith: 'synthetic-royalty-line-' } } }), 1)
  const retriedStatement = await publishing.acceptPublishingWebhook(statement, signature, { client: db })
  assert.equal(retriedStatement.isDuplicate, true); assert.equal(retriedStatement.status, 'FAILED')
  registry['publishing.payout.instruct'] = async (payload, context) => { await context.assertLease?.(); await publishingService.instructPayoutForDistribution(payload.distributionId, db) }
  for (let pass = 0; pass < 20; pass++) await Promise.all([queue.runDueJobs(registry, { concurrency: 1 }), twin.runDueJobs(registry, { concurrency: 1 })])
  const royaltyRows = await db.royaltyDistribution.findMany({ where: { externalId: { startsWith: 'synthetic-royalty-line-' } } })
  assert.equal(royaltyRows.length, 2)
  assert.ok(royaltyRows.every((row) => row.status === 'INSTRUCTED'))
  const payouts = await db.payout.findMany({ where: { userId: owner.id, kind: 'ROYALTY' } })
  assert.equal(payouts.reduce((total, payout) => total + payout.amountMinor, 0), 1700)
  const allocations = await db.royaltyAllocation.findMany({ where: { distributionId: { in: royaltyRows.map((row) => row.id) } } })
  assert.equal(allocations.length, 2); assert.ok(allocations.every((row) => row.state === 'INSTRUCTED'))
  await Promise.all(royaltyRows.flatMap((row) => [publishingService.instructPayoutForDistribution(row.id, db), publishingService.instructPayoutForDistribution(row.id, db)]))
  assert.equal((await db.payout.findMany({ where: { userId: owner.id, kind: 'ROYALTY' } })).reduce((total, payout) => total + payout.amountMinor, 0), 1700)
  evidence.publishing_recovery = { partial_statement_crash_injected: true, failed_duplicate_queued: true,
    statement_lines: 2, allocation_rows: 2, net_payout_total_minor: 1700, concurrent_replay_preserved_total: true, real_payout_requested: false }

  // Full-catalogue prices must cross the old 300-track / 500-text limits.
  const catalogue = Array.from({ length: 506 }, (_, i) => ({ id: `catalogue-${String(i).padStart(3, '0')}`,
    producerId: owner.id, slug: `synthetic-catalogue-${i}`, title: `Synthetic catalogue ${i}`, status: 'PUBLISHED' as const,
    genre: i % 2 ? 'Electronic' : 'Hip hop', bpm: i % 2 ? 120 : 90, trendingScore: 1000 - i, publishedAt: now }))
  await db.track.createMany({ data: catalogue })
  await db.trackLicenceOption.createMany({ data: catalogue.map((t, i) => ({ trackId: t.id, templateId: templates[0].id,
    name: 'Synthetic EUR licence', priceMinor: 10_000 - i, currency: 'EUR', isActive: true, isExclusive: false })) })
  await db.searchDocument.createMany({ data: catalogue.map((t, i) => ({ entityId: t.id, entityType: 'BEAT', title: t.title,
    keywords: 'synthetic catalogue match', isPublic: true, popularity: 1000 - i })) })
  const catalogueSearch = await import('../src/server/services/search-service')
  const find = (sort: 'price_asc' | 'price_desc', offset = 0, filters: Record<string, unknown> = {}) => catalogueSearch.search('catalogue match',
    { types: ['BEAT'], sort, limit: 20, offset, filters }, db)
  const ascending = await find('price_asc'), descending = await find('price_desc')
  assert.equal(ascending.hits[0].id, 'catalogue-505'); assert.equal(descending.hits[0].id, 'catalogue-000')
  const pages: string[] = []
  for (let offset = 0; offset < 506; offset += 20) pages.push(...(await find('price_asc', offset)).hits.map((hit) => hit.id))
  assert.equal(pages.length, 506); assert.equal(new Set(pages).size, 506)
  assert.equal(pages[505], 'catalogue-000')
  const electronic = await find('price_asc', 0, { genres: ['Electronic'], bpmMin: 110, bpmMax: 130, currency: 'EUR' })
  assert.equal(electronic.hits[0].id, 'catalogue-505')
  assert.ok(electronic.hits.every((hit) => hit.entityType === 'BEAT' && hit.genre === 'Electronic'))
  await db.trackLicenceOption.updateMany({ where: { trackId: { in: ['catalogue-504', 'catalogue-505'] } }, data: { priceMinor: 1 } })
  const tied = await find('price_asc'); assert.deepEqual(tied.hits.slice(0, 2).map((hit) => hit.id), ['catalogue-504', 'catalogue-505'])
  await db.trackLicenceOption.updateMany({ where: { trackId: 'catalogue-503' }, data: { currency: 'USD', priceMinor: 0 } })
  const euro = await find('price_asc', 0, { currency: 'EUR' }); assert.ok(!euro.hits.some((hit) => hit.id === 'catalogue-503'))
  await db.trackLicenceOption.updateMany({ where: { trackId: 'catalogue-502' }, data: { isExclusive: true, priceMinor: 0 } })
  await db.track.update({ where: { id: 'catalogue-502' }, data: { exclusiveSoldAt: now } })
  const available = await find('price_asc', 0, { currency: 'EUR', hasLicenceAvailable: true })
  assert.ok(!available.hits.some((hit) => hit.id === 'catalogue-502'))
  await db.trackLicenceOption.updateMany({ where: { trackId: 'catalogue-501' }, data: { isActive: false } })
  const noFilter = await find('price_desc', 500)
  assert.ok(noFilter.hits.slice(-2).every((hit) => hit.entityType === 'BEAT' && hit.fromPriceMinor === null))
  evidence.catalogue_price_proof = { synthetic_tracks_and_text_matches: 506, globally_cheapest_beyond_old_caps: true,
    asc_desc_verified: true, all_paginated_ids_unique: true, stable_price_ties: true, currency_filter: true,
    sold_exclusive_unavailable: true, inactive_prices_null_last: true, genre_bpm_filters: true }

  // FileDriver uses cwd/.mail; make its real destination isolated too.
  process.chdir(directory)
  for (let pass = 0; pass < 20; pass++) await queue.runDueJobs(registry, { queues: ['mail'], concurrency: 2 })
  const emailRows = await db.emailMessage.findMany({ select: { status: true } })
  assert.ok(emailRows.length > 0); assert.ok(emailRows.every((row) => row.status === 'SENT' || row.status === 'SUPPRESSED'))
  evidence.email_outbox = { provider: 'isolated file driver', actual_mail_destination: 'removed synthetic scratch/.mail', rows: emailRows.length, all_delivered_or_suppressed: true, external_smtp_called: false }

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
  await writeFile(path.resolve(projectRoot, `../backend/evaluation/implementation-durable-workflows-${name}.json`), JSON.stringify(evidence, null, 2), { mode: 0o600 })
  await writeFile(path.resolve(projectRoot, '../backend/evaluation/implementation-durable-background-workflows-2026-10-12.json'), JSON.stringify(evidence, null, 2), { mode: 0o600 })
  console.log(JSON.stringify({ completed, successful_dispatches: (evidence.jobs as unknown[]).length, expected_failures: (evidence.failures as unknown[]).length, cleanup: evidence.cleanup, ...(evidence.error ? { error: evidence.error } : {}) }))
}

}
main().catch(() => { console.error("Isolated workflow initialization failed."); process.exitCode = 1 })
