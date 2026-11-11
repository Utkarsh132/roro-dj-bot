// Executed only inside the disposable Linux image under the bounded harness.
// No existing accounts, secrets or storage are imported into this fixture.
import { createReadStream } from 'node:fs'
import { readFile, writeFile, stat, unlink, rename } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { execFileSync } from 'node:child_process'
import { randomUUID, createHash } from 'node:crypto'

const mode = process.argv[2]
if (mode === 'pool') {
  process.env.DATABASE_POOL_MAX = '2'
  process.env.DATABASE_CONNECTION_TIMEOUT_MS = '1000'
  process.env.PGAPPNAME = 'roro-small-server-pool-fixture'
}
const { db } = await import('/app/src/lib/db.ts')
const { hashPassword } = await import('/app/src/lib/crypto.ts')
const { getStorage } = await import('/app/src/lib/storage/index.ts')
const { createAsset, getAssetForViewer } = await import('/app/src/server/services/asset-service.ts')
const { queueTrackAudio } = await import('/app/src/server/services/audio-service.ts')
const { closeQueue } = await import('/app/src/lib/queue/index.ts')
const statePath = '/tmp/roro-small-server-state.json'
const storage = getStorage()

async function ready() {
  try {
    const response = await fetch('http://127.0.0.1:3000/api/health', { signal: AbortSignal.timeout(3000) })
    return { ready: response.status === 200 && (await response.json()).status === 'ok' }
  } catch { return { ready: false } }
}

async function http() {
  const config = JSON.parse(process.argv[3] || '{}')
  if (!Number.isInteger(config.requests) || config.requests < 1 || config.requests > 20
      || !(config.rps > 0 && config.rps <= 4) || !(config.duration >= 5 && config.duration <= 60)
      || (config.requests - 1) / config.rps > config.duration) throw new Error('HTTP fixture budget exceeded.')
  const rows = [], pending = [], paths = ['/api/health', '/beats', '/explore', '/']
  const before = performance.now()
  for (let index = 0; index < config.requests; index++) {
    const delay = index / config.rps * 1000 - (performance.now() - before)
    if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay))
    while (pending.length >= 2) await Promise.race(pending)
    const request = (async () => {
      const start = performance.now(), row = { request: index, path: paths[index % paths.length] }
      let bytes = 0, limited = false
      try {
        const response = await fetch('http://127.0.0.1:3000' + row.path, {
          headers: { 'User-Agent': 'RORO-disposable-small-server/2026-10-13' }, signal: AbortSignal.timeout(8000), redirect: 'manual' })
        const reader = response.body.getReader()
        try {
          for (;;) {
            const chunk = await reader.read()
            if (chunk.done) break
            bytes += chunk.value.byteLength
            if (bytes > 512 * 1024) { limited = true; break }
          }
        } finally { await reader.cancel().catch(() => undefined) }
        Object.assign(row, { status: response.status, bytes_observed: bytes, body_limited: limited })
      } catch (error) { row.failure_category = error.name }
      row.duration_ms = Math.round((performance.now() - start) * 1000) / 1000
      rows.push(row)
    })()
    pending.push(request)
    request.finally(() => pending.splice(pending.indexOf(request), 1))
  }
  await Promise.all(pending)
  const durations = rows.map(row => row.duration_ms).sort((a, b) => a - b)
  return { requests: rows.sort((a, b) => a.request - b.request), elapsed_seconds: Math.round((performance.now() - before)) / 1000,
    latency_ms: { p50: durations[Math.floor((durations.length - 1) * .5)], p95: durations[Math.floor((durations.length - 1) * .95)] },
    generator_scope: 'app_container_loopback_within_app_cpu_memory_quota',
    note: 'Small sample and internal generator; no host/CDN/network capacity SLO follows.' }
}

async function packaging() {
  const { getAllPosts } = await import('/app/src/lib/blog.ts')
  const posts = await getAllPosts()
  const mailProbe = '/app/.mail/synthetic-packaging-' + randomUUID()
  await writeFile(mailProbe, 'synthetic-file-mail-write-test', { flag: 'wx', mode: 0o600 })
  const mailReadable = await readFile(mailProbe, 'utf8') === 'synthetic-file-mail-write-test'
  await unlink(mailProbe)
  const routes = await readFile('/proc/net/route', 'utf8')
  return { published_blog_posts: posts.length, runtime_blog_rendered: posts.every(post => post.html.length > 0),
    file_mail_writable_as_runtime_user: mailReadable,
    default_ipv4_route_present: routes.split('\n').slice(1).some(row => row.split(/\s+/)[1] === '00000000') }
}

async function pool() {
  const { default: pg } = await import('/app/node_modules/pg/lib/index.js')
  const { Pool } = pg
  const observer = new Pool({ connectionString: process.env.DATABASE_URL, max: 1,
    connectionTimeoutMillis: 5000, application_name: 'roro-pool-observer' })
  try {
    await Promise.all([db.$queryRawUnsafe('SELECT 1 AS value'), db.$queryRawUnsafe('SELECT 1 AS value')])
    const held = Promise.all([db.$queryRawUnsafe('SELECT 1 AS value FROM pg_sleep(3)'),
      db.$queryRawUnsafe('SELECT 1 AS value FROM pg_sleep(3)')])
    await new Promise(resolve => setTimeout(resolve, 100))
    const observed = await observer.query("SELECT count(*)::int AS connections FROM pg_stat_activity WHERE application_name='roro-small-server-pool-fixture'")
    const before = performance.now()
    let refused = false
    try { await db.$queryRawUnsafe('SELECT 1 AS value') } catch { refused = true }
    const waitMs = performance.now() - before
    await held
    const recovered = await db.$queryRawUnsafe('SELECT 1 AS value')
    return { configured_pool_max: 2, configured_connection_deadline_ms: 1000, observed_connections: observed.rows[0].connections,
      exhausted_pool_request_refused: refused, refused_wait_ms: Math.round(waitMs * 1000) / 1000,
      recovered_after_release: recovered[0]?.value === 1 }
  } finally { await observer.end() }
}

async function prepare() {
  if (await db.user.count() !== 0 || await db.asset.count() !== 0 || await db.jobRecord.count() !== 0) {
    throw new Error('Disposable schema is not empty; refusing to use existing data.')
  }
  const suffix = randomUUID().replaceAll('-', '').slice(0, 12)
  const passwordHash = await hashPassword(randomUUID() + randomUUID())
  const users = []
  for (const label of ['owner', 'foreign']) {
    const handle = `smallserver${label}${suffix}`
    users.push(await db.user.create({ data: {
      email: `${label}-${suffix}@small-server.invalid`, emailNormalized: `${label}-${suffix}@small-server.invalid`,
      handle, handleDisplay: handle, handleConfusable: handle, displayName: `Synthetic ${label}`,
      passwordHash, role: label === 'owner' ? 'PRODUCER' : 'ARTIST', status: 'ACTIVE', emailVerifiedAt: new Date(),
    } }))
  }
  const owner = users[0]
  const actor = { id: owner.id, email: owner.email, emailVerifiedAt: owner.emailVerifiedAt, handle: owner.handle,
    handleDisplay: owner.handleDisplay, displayName: owner.displayName, role: owner.role, staffRole: null, status: owner.status }
  const source = '/tmp/small-server-synthetic.wav'
  execFileSync('ffmpeg', ['-hide_banner', '-v', 'error', '-nostdin', '-f', 'lavfi', '-i',
    'sine=frequency=440:sample_rate=48000:duration=320', '-ac', '2', '-c:a', 'pcm_s16le', '-y', source],
    { timeout: 45_000, stdio: 'ignore' })
  const bytes = (await stat(source)).size
  if (bytes <= 0 || bytes > 100 * 1024 * 1024) throw new Error('Synthetic source exceeded the fixture limit.')
  const key = `audio/master/${owner.id}/small-server-${suffix}.wav`
  const stored = await storage.putStream(key, Readable.toWeb(createReadStream(source)), { byteSize: bytes, contentType: 'audio/wav' })
  const created = await createAsset(actor, { purpose: 'AUDIO_MASTER', visibility: 'PRIVATE', status: 'READY',
    storageKey: key, storageBucket: stored.bucket, mimeType: 'audio/wav', byteSize: stored.byteSize,
    sha256: stored.sha256, originalName: 'synthetic-small-server.wav' })
  const tracks = []
  for (let index = 0; index < 2; index++) {
    tracks.push(await db.track.create({ data: { producerId: owner.id, slug: `small-server-${suffix}-${index}`,
      title: `Synthetic contention ${index + 1}`, masterAssetId: created.asset.id } }))
  }
  const state = { actor, ownerId: owner.id, foreignId: users[1].id, assetId: created.asset.id,
    masterKey: key, masterSha256: stored.sha256, masterBytes: stored.byteSize, tracks: tracks.map(track => track.id) }
  await writeFile(statePath, JSON.stringify(state), { mode: 0o600, flag: 'wx' })
  return { synthetic: true, user_count: users.length, audio_bytes: bytes, duration_seconds: 320,
    source_rate: 48000, source_channels: 2, track_count: tracks.length, copied_original_rows: 0 }
}

async function queue() {
  const state = JSON.parse(await readFile(statePath, 'utf8'))
  const jobs = []
  for (const trackId of state.tracks) jobs.push(await queueTrackAudio(state.actor, trackId, state.assetId))
  return { count: jobs.length, versions: jobs.map(job => job.audioVersion), job_ids: jobs.map(job => job.jobId) }
}

async function storedHash(key) {
  const reader = (await storage.openRead(key, { signal: AbortSignal.timeout(45_000) })).getReader()
  const hash = createHash('sha256')
  let bytes = 0
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      bytes += chunk.value.byteLength
      if (bytes > 100 * 1024 * 1024) throw new Error('Stored fixture exceeded the byte cap.')
      hash.update(chunk.value)
    }
    return { bytes, sha256: hash.digest('hex') }
  } finally { await reader.cancel().catch(() => undefined) }
}

async function inspect(recovery = false) {
  const state = JSON.parse(await readFile(statePath, 'utf8'))
  const master = await db.asset.findUnique({ where: { id: state.assetId } })
  const tracks = await db.track.findMany({ where: { id: { in: recovery ? state.recoveryTracks : state.tracks } },
    include: { previewAsset: true } })
  const jobs = await db.jobRecord.findMany({ select: { id: true, name: true, status: true, attempts: true,
    createdAt: true, startedAt: true, finishedAt: true, runAt: true, leaseExpiresAt: true } })
  const outputs = []
  for (const track of tracks) {
    const object = track.previewAsset && await storage.stat(track.previewAsset.storageKey)
    const actual = object ? await storedHash(track.previewAsset.storageKey) : null
    const envelope = track.waveformPeaks
    const finiteWaveform = !!envelope && Number.isFinite(envelope.duration) && Math.abs(envelope.duration - 320) < .01
      && Array.isArray(envelope.peaks) && envelope.peaks.length === 1000
      && envelope.peaks.every(peak => Number.isFinite(peak) && peak >= 0 && peak <= 1)
      && envelope.peaks.some(peak => peak > 0)
    outputs.push({ audio_version: track.audioVersion, track_status: track.status, preview_ready: track.previewAsset?.status === 'READY',
      stored_preview_exists: !!object, stored_size_matches: !!object && object.byteSize === track.previewAsset.byteSize,
      stored_sha256_matches: actual?.sha256 === track.previewAsset?.sha256 && actual?.bytes === track.previewAsset?.byteSize,
      preview_owned_by_master_owner: track.previewAsset?.ownerId === state.ownerId,
      derived_from_current_master: track.previewAsset?.metadata?.derivedFromAssetId === track.masterAssetId,
      expected_master_retained: track.masterAssetId === (recovery ? state.replacementAssetId : state.assetId),
      expected_version_retained: track.audioVersion === (recovery && track.id === state.recoveryTracks[2] ? 2 : 1),
      waveform_present: !!track.waveformPeaks, waveform_finite: finiteWaveform,
      waveform_peaks: envelope?.peaks?.length ?? 0 })
  }
  const masterObject = await storage.stat(state.masterKey)
  const originalBytes = masterObject ? await storedHash(state.masterKey) : null
  const replacementBytes = recovery ? await storedHash(state.replacementKey) : null
  const foreign = await db.user.findUnique({ where: { id: state.foreignId } })
  let foreignDenied = false, guestDenied = false
  try { await getAssetForViewer(foreign, state.assetId) } catch (error) { foreignDenied = error.code === 'NOT_FOUND' }
  try { await getAssetForViewer(null, state.assetId) } catch (error) { guestDenied = error.code === 'NOT_FOUND' }
  const owner = await getAssetForViewer(state.actor, state.assetId)
  return { jobs, tracks: outputs, original_master_sha_preserved: master?.sha256 === state.masterSha256,
    master_stored_bytes_match: originalBytes?.bytes === state.masterBytes && originalBytes?.sha256 === state.masterSha256,
    private_master_remained_private: master?.visibility !== 'PUBLIC', owner_service_access: owner.ownerId === state.ownerId,
    replacement_master_exact_bytes: !recovery || replacementBytes?.bytes === state.masterBytes && replacementBytes?.sha256 === state.masterSha256,
    foreign_service_denied: foreignDenied, guest_service_denied: guestDenied,
    privacy_scope: 'Actual asset service predicates; HTTP/session/proxy isolation is a separate acceptance gate.',
    completed_outputs_verified: tracks.length === (recovery ? 3 : 2) && outputs.every(output => output.preview_ready
      && output.stored_preview_exists && output.stored_size_matches && output.stored_sha256_matches
      && output.preview_owned_by_master_owner && output.derived_from_current_master && output.expected_master_retained
      && output.expected_version_retained && output.waveform_finite)
      && (!recovery || replacementBytes?.bytes === state.masterBytes && replacementBytes?.sha256 === state.masterSha256)
      && originalBytes?.sha256 === state.masterSha256 && master?.visibility !== 'PUBLIC' && foreignDenied && guestDenied }
}

async function prepareRecovery() {
  const state = JSON.parse(await readFile(statePath, 'utf8'))
  if (state.recoveryTracks) throw new Error('Recovery fixture already prepared.')
  const suffix = randomUUID().replaceAll('-', '').slice(0, 12)
  const key = `audio/master/${state.ownerId}/recovery-${suffix}.wav`
  const stored = await storage.putStream(key, Readable.toWeb(createReadStream('/tmp/small-server-synthetic.wav')),
    { byteSize: state.masterBytes, contentType: 'audio/wav' })
  const created = await createAsset(state.actor, { purpose: 'AUDIO_MASTER', visibility: 'PRIVATE', status: 'READY',
    storageKey: key, storageBucket: stored.bucket, mimeType: 'audio/wav', byteSize: stored.byteSize,
    sha256: stored.sha256, originalName: 'synthetic-recovery.wav' })
  state.replacementAssetId = created.asset.id
  state.replacementKey = key
  state.recoveryTracks = []
  for (const scenario of ['interruption', 'missing-file', 'stale-version']) {
    const track = await db.track.create({ data: { producerId: state.ownerId, slug: `recovery-${suffix}-${scenario}`,
      title: `Synthetic ${scenario}`, masterAssetId: created.asset.id } })
    state.recoveryTracks.push(track.id)
  }
  await writeFile(statePath, JSON.stringify(state), { mode: 0o600 })
  return { synthetic: true, recovery_tracks: 3, replacement_master_bytes: stored.byteSize,
    replacement_master_sha_matches: stored.sha256 === state.masterSha256 }
}

async function recoveryQueue() {
  const state = JSON.parse(await readFile(statePath, 'utf8'))
  const config = JSON.parse(process.argv[3] || '{}')
  const scenario = config.scenario
  const index = ['interruption', 'missing-file', 'stale-version'].indexOf(scenario)
  if (index < 0 || !state.recoveryTracks || await db.jobRecord.count() > 5) throw new Error('Recovery fixture budget exceeded.')
  if (index === 2 && !['old', 'current'].includes(config.phase)) throw new Error('Explicit stale-version reservation phase required.')
  const jobs = []
  jobs.push(await queueTrackAudio(state.actor, state.recoveryTracks[index],
    index === 2 && config.phase === 'old' ? state.assetId : state.replacementAssetId))
  return { scenario, ...(config.phase ? { phase: config.phase } : {}),
    job_ids: jobs.map(job => job.jobId), versions: jobs.map(job => job.audioVersion) }
}

async function missingFile() {
  const state = JSON.parse(await readFile(statePath, 'utf8'))
  const hide = JSON.parse(process.argv[3] || '{}').hide
  if (typeof hide !== 'boolean') throw new Error('Explicit hide/restore operation required.')
  const source = path.join('/app/.storage', storage.bucket, state.replacementKey)
  if (!source.startsWith('/app/.storage/')) throw new Error('Fixture storage path escaped its fresh volume.')
  await rename(hide ? source : source + '.fixture-outage', hide ? source + '.fixture-outage' : source)
  return { synthetic_only: true, operation: hide ? 'temporarily_unavailable' : 'restored_exact_object' }
}

try {
  const modes = { prepare, queue, inspect, pool, packaging, ready, http,
    'recovery-prepare': prepareRecovery, 'recovery-queue': recoveryQueue, 'missing-file': missingFile,
    'recovery-inspect': () => inspect(true) }
  if (!Object.hasOwn(modes, mode)) throw new Error('Unsupported fixture mode.')
  console.log(JSON.stringify(await modes[mode]()))
} finally {
  await closeQueue()
  await db.$disconnect()
}
