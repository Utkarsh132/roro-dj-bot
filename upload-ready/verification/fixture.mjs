// Disposable package acceptance. Run ONLY through local_release.py in the
// labelled internal-network app container. Never imports existing user data.
import http from 'node:http'
import path from 'node:path'
import { readFile, writeFile, access } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'

const mode = process.argv[2]
const statePath = '/app/.mail/.release-fixture-state.json'
const origin = 'http://localhost:3017'
const checks = []
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
class FixtureFailure extends Error {}
function proof(condition, category) { if (!condition) throw new FixtureFailure(category) }
function passed(name) { checks.push(name) }
function syntheticWave() {
  const samples = 48000, bytes = Buffer.alloc(44 + samples * 2)
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(48000, 24); bytes.writeUInt32LE(96000, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36); bytes.writeUInt32LE(samples * 2, 40)
  for (let index = 0; index < samples; index++) bytes.writeInt16LE(Math.round(Math.sin(index * Math.PI * 880 / 48000) * 7000), 44 + index * 2)
  return bytes
}

function guardEnvironment() {
  const parsed = new URL(process.env.DATABASE_URL)
  proof(process.env.RORO_RELEASE_FIXTURE === 'roro-release-check-20261016'
    && process.env.APP_ENV === 'demo' && process.env.PAYMENT_PROVIDER === 'simulated'
    && process.env.EMAIL_DRIVER === 'file' && process.env.STORAGE_DRIVER === 'local'
    && process.env.LOCAL_STORAGE_DIR === '/app/.storage'
    && parsed.hostname === 'postgres' && parsed.pathname === '/roro_release_check_20261016'
    && process.env.REDIS_URL === 'redis://redis:6379', 'nonlocal_fixture_environment_refused')
  for (const key of ['SMTP_URL', 'LLM_API_KEY', 'YOUTUBE_API_KEY', 'S3_ENDPOINT', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY']) {
    proof(!process.env[key], 'external_fixture_provider_refused')
  }
}

guardEnvironment()
const { db } = await import('/app/src/lib/db.ts')
const { hashPassword, verifyPassword } = await import('/app/src/lib/crypto.ts')
const { getStorage } = await import('/app/src/lib/storage/index.ts')
const storage = getStorage()
const database = await db.$queryRaw`SELECT current_database() AS name`
proof(database[0].name === 'roro_release_check_20261016', 'wrong_database_identity')
async function state() { return JSON.parse(await readFile(statePath, 'utf8')) }
async function save(value) { await writeFile(statePath, JSON.stringify(value), { mode: 0o600 }) }
async function waitFor(check, category, timeoutMs = 60000) {
  const end = Date.now() + timeoutMs
  do { const result = await check(); if (result) return result; await new Promise(resolve => setTimeout(resolve, 500)) } while (Date.now() < end)
  throw new FixtureFailure(category)
}

function request(route, options = {}, session = null) {
  proof(route.startsWith('/') && !route.startsWith('//'), 'external_http_target_refused')
  let body = options.body
  const headers = { Host: 'localhost:3017', ...options.headers }
  if (options.json !== undefined) { body = Buffer.from(JSON.stringify(options.json)); headers['content-type'] = 'application/json' }
  if (body !== undefined) headers['content-length'] = Buffer.byteLength(body)
  if (session) { headers.Cookie = session.cookie; headers['x-roro-csrf'] = session.csrf }
  if (options.method && options.method !== 'GET') headers.Origin = origin
  return new Promise((resolve, reject) => {
    const started = performance.now()
    const req = http.request({ hostname: '127.0.0.1', port: 3000, path: route,
      method: options.method || 'GET', headers }, response => {
      const chunks = []; let bytes = 0
      response.on('data', chunk => {
        bytes += chunk.length
        if (bytes > 4 * 1024 * 1024) { req.destroy(new FixtureFailure('response_byte_budget')); return }
        chunks.push(chunk)
      })
      response.on('error', reject)
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers,
        body: Buffer.concat(chunks), ms: Math.round(performance.now() - started) }))
    })
    req.setTimeout(15000, () => req.destroy(new FixtureFailure('local_http_deadline')))
    req.on('error', reject); req.end(body)
  })
}

async function baseline() {
  proof(await db.user.count() === 0 && await db.asset.count() === 0 && await db.payout.count() === 0, 'fixture_database_not_empty')
  let exists = false; try { await access(statePath); exists = true } catch {}
  proof(!exists, 'fixture_state_already_exists')
  const password = 'Release-' + randomUUID() + '-A9!', passwordHash = await hashPassword(password)
  const accounts = []
  for (const name of ['owner', 'foreign']) {
    const handle = 'release' + name + randomUUID().replaceAll('-', '').slice(0, 12)
    const row = await db.user.create({ data: { email: `${handle}@release-check.invalid`, emailNormalized: `${handle}@release-check.invalid`,
      handle, handleDisplay: handle, handleConfusable: handle, displayName: `Synthetic release ${name}`,
      passwordHash, role: 'BOTH', status: 'ACTIVE', emailVerifiedAt: new Date(), profile: { create: {} } } })
    accounts.push({ id: row.id, email: row.email, handle: row.handle })
  }
  const bytes = syntheticWave(), key = `synthetic-release/${randomUUID()}.wav`
  const stored = await storage.put(key, bytes, { contentType: 'audio/wav' })
  const asset = await db.asset.create({ data: { ownerId: accounts[0].id, purpose: 'AUDIO_MASTER', visibility: 'PRIVATE',
    status: 'READY', storageKey: key, storageBucket: stored.bucket, sha256: digest(bytes), byteSize: bytes.length,
    mimeType: 'audio/wav', originalName: 'synthetic-release.wav' } })
  const payout = await db.payout.create({ data: { userId: accounts[0].id, amountMinor: 100, currency: 'EUR', status: 'PAID',
    periodStart: new Date('2026-01-01T00:00:00Z'), periodEnd: new Date('2026-01-02T00:00:00Z'),
    paidAt: new Date(), reference: 'SIMULATED-RELEASE-NO-ACTUAL-PAYMENT' } })
  const oldRows = {}
  for (const [table, ids] of [['User', accounts.map(row => row.id)], ['Asset', [asset.id]], ['Payout', [payout.id]]]) {
    oldRows[table] = await db.$queryRawUnsafe(`SELECT to_jsonb(t) AS row FROM "${table}" t WHERE id = ANY($1::text[]) ORDER BY id`, ids)
  }
  const output = { password, accounts, assetId: asset.id, key, sha256: digest(bytes), byteSize: bytes.length,
    payoutId: payout.id, oldRows, prepared: false }
  await writeFile(statePath, JSON.stringify(output), { mode: 0o600, flag: 'wx' })
  passed('exactly_two_synthetic_accounts_private_master_and_simulated_financial_row')
}

async function migrationReadback() {
  const saved = await state()
  for (const [table, rows] of Object.entries(saved.oldRows)) {
    for (const { row } of rows) {
      const current = await db.$queryRawUnsafe(`SELECT to_jsonb(t) AS row FROM "${table}" t WHERE id=$1`, row.id)
      proof(current.length === 1 && Object.entries(row).every(([key, value]) => JSON.stringify(current[0].row[key]) === JSON.stringify(value)), 'migration_changed_existing_' + table.toLowerCase())
    }
  }
  proof(digest(await storage.get(saved.key)) === saved.sha256, 'migration_media_bytes_changed')
  for (const account of saved.accounts) {
    const row = await db.user.findUnique({ where: { id: account.id } })
    proof(row && await verifyPassword(saved.password, row.passwordHash), 'migration_password_verification_failed')
  }
  passed('baseline_ids_password_hashes_ownership_financial_rows_and_exact_media_preserved')
}

async function seed() {
  let saved
  try { saved = await state() } catch { await baseline(); saved = await state() }
  proof(!saved.prepared && await db.user.count() === 2, 'fixture_seed_refused')
  const track = await db.track.create({ data: { producerId: saved.accounts[0].id,
    slug: 'release-' + randomUUID(), title: 'Synthetic release house beat', masterAssetId: saved.assetId } })
  const template = await db.licenceTemplate.create({ data: { key: 'release-' + randomUUID(), name: 'Synthetic release licence',
    summary: 'Local simulated checkout only', bodyMarkdown: 'Synthetic test licence. No actual commercial rights or payment.', isSystem: false } })
  const option = await db.trackLicenceOption.create({ data: { trackId: track.id, templateId: template.id,
    name: 'Synthetic WAV licence', priceMinor: 1000, currency: 'EUR', fileFormats: ['WAV'] } })
  for (const flag of [{ key: 'PAYMENTS', isEnabled: true, rolloutPercent: 100 }, { key: 'DJ_COPILOT', isEnabled: true, rolloutPercent: 100 },
    { key: 'DJ_COPILOT_BETA_USER:' + saved.accounts[0].id, isEnabled: true, rolloutPercent: 100 }]) {
    await db.featureFlag.create({ data: { ...flag, description: 'Disposable synthetic release acceptance only' } })
  }
  Object.assign(saved, { trackId: track.id, optionId: option.id, prepared: true })
  await save(saved)
  passed('fixture_catalogue_created_payments_simulated_beta_exact_owner_only')
}

async function login(saved) {
  const sessions = []
  for (const account of saved.accounts) {
    const response = await request('/api/auth/signin', { method: 'POST', json: { email: account.email, password: saved.password } })
    proof(response.status === 200 && JSON.parse(response.body).user.id === account.id, 'website_login_failed')
    const cookies = response.headers['set-cookie'] || []
    proof(cookies.some(value => value.startsWith('roro_session=') && /; HttpOnly/i.test(value) && /; Secure/i.test(value)
      && /; SameSite=lax/i.test(value)), 'session_cookie_security_failed')
    const csrf = cookies.find(value => value.startsWith('roro_csrf='))?.split(';')[0].slice('roro_csrf='.length)
    proof(csrf, 'csrf_cookie_missing')
    sessions.push({ cookie: cookies.map(value => value.split(';')[0]).join('; '), csrf })
  }
  saved.sessions = sessions; await save(saved)
  passed('two_real_website_logins_with_secure_httponly_session_cookie')
}

async function check() {
  const saved = await state(); proof(saved.prepared && !saved.checked, 'fixture_check_refused')
  for (const route of ['/', '/beats', '/services', '/search', '/signin', '/lyrics', '/feedback']) {
    const page = await request(route)
    proof(page.status === 200 && /<html[\s>]/i.test(page.body.toString()) && !/Internal Server Error/i.test(page.body.toString()), 'public_page_render_failed')
  }
  passed('seven_packaged_public_pages_render_html_not_status_only')
  await login(saved)
  const owner = await request('/api/assets/' + saved.assetId, {}, saved.sessions[0])
  proof(owner.status === 200 && digest(owner.body) === saved.sha256 && owner.body.length === saved.byteSize
    && /no-store/.test(owner.headers['cache-control'] || ''), 'private_owner_exact_bytes_failed')
  for (const viewer of [null, saved.sessions[1]]) {
    proof((await request('/api/assets/' + saved.assetId, {}, viewer)).status === 404, 'private_foreign_or_guest_allowed')
  }
  const range = await request('/api/assets/' + saved.assetId, { headers: { Range: 'bytes=40-103' } }, saved.sessions[0])
  proof(range.status === 206 && range.body.equals(owner.body.subarray(40, 104)) && range.headers['content-range'] === `bytes 40-103/${saved.byteSize}`, 'authorized_seek_exact_bytes_failed')
  const download = await request('/api/assets/' + saved.assetId + '?download=1', {}, saved.sessions[0])
  proof(download.status === 200 && digest(download.body) === saved.sha256 && /attachment/i.test(download.headers['content-disposition'] || ''), 'authorized_download_failed')
  const metadata = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_name,sample_rate,channels', '-of', 'json',
    path.join('/app/.storage', storage.bucket, saved.key)], { encoding: 'utf8', timeout: 10000 }))
  proof(Number(metadata.format.duration) > 0.99 && metadata.streams[0].codec_name === 'pcm_s16le', 'synthetic_media_not_decodable')
  passed('owner_exact_private_audio_download_range_decode_foreign_and_guest_denial')
  const bytes = syntheticWave(), boundary = 'release-' + randomUUID()
  const multipart = Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="purpose"\r\n\r\nAUDIO_MASTER\r\n--${boundary}\r\nContent-Disposition: form-data; name="visibility"\r\n\r\nPRIVATE\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="synthetic-upload.wav"\r\nContent-Type: audio/wav\r\n\r\n`), bytes, Buffer.from(`\r\n--${boundary}--\r\n`)])
  // A fixture assertion can fail after an application operation succeeded.
  // Resume only this run's specifically named synthetic objects; never mint
  // another order/upload merely because its acknowledgement was interrupted.
  const previousUploads = await db.asset.findMany({ where: { ownerId: saved.accounts[0].id, originalName: 'synthetic-upload.wav' } })
  proof(previousUploads.length <= 1, 'duplicate_synthetic_multipart_objects')
  let uploadAsset = previousUploads[0]
  if (!uploadAsset) {
    const uploaded = await request('/api/assets/upload', { method: 'POST', body: multipart, headers: { 'content-type': 'multipart/form-data; boundary=' + boundary } }, saved.sessions[0])
    proof(uploaded.status === 201, 'multipart_upload_failed')
    uploadAsset = JSON.parse(uploaded.body).asset
  }
  const actualUpload = await db.asset.findUnique({ where: { id: uploadAsset.id } })
  proof(actualUpload.ownerId === saved.accounts[0].id && actualUpload.visibility === 'PRIVATE' && actualUpload.status === 'READY'
    && digest(await storage.get(actualUpload.storageKey)) === digest(bytes), 'uploaded_database_and_stored_bytes_mismatch')
  passed('actual_multipart_upload_persisted_owned_private_bytes')
  const previousReservations = await db.uploadReservation.findMany({ where: { ownerId: saved.accounts[0].id, originalName: 'synthetic-resumable.wav' } })
  proof(previousReservations.length <= 1, 'duplicate_synthetic_reservations')
  let upload = previousReservations[0]
  if (!upload) {
    const reservation = await request('/api/assets/uploads', { method: 'POST', json: { purpose: 'AUDIO_MASTER', visibility: 'PRIVATE',
      filename: 'synthetic-resumable.wav', byteSize: bytes.length, sha256: digest(bytes) } }, saved.sessions[0])
    proof(reservation.status === 201, 'resumable_reservation_failed')
    upload = JSON.parse(reservation.body).upload
  }
  proof((await request('/api/assets/uploads/' + upload.id, {}, saved.sessions[1])).status === 404, 'foreign_upload_reservation_allowed')
  if (upload.state !== 'COMPLETE') {
    const part = await request(`/api/assets/uploads/${upload.id}/parts/0`, { method: 'PUT', body: bytes, headers: {
      'content-type': 'application/octet-stream', 'x-roro-upload-offset': '0', 'x-roro-upload-size': String(bytes.length), 'x-roro-upload-sha256': digest(bytes) } }, saved.sessions[0])
    proof(part.status === 200, 'resumable_part_failed')
  }
  const complete = await request(`/api/assets/uploads/${upload.id}/complete`, { method: 'POST' }, saved.sessions[0])
  proof(complete.status === 200, 'resumable_completion_failed')
  const completed = JSON.parse(complete.body)
  const again = await request(`/api/assets/uploads/${upload.id}/complete`, { method: 'POST' }, saved.sessions[0])
  proof(again.status === 200 && JSON.parse(again.body).asset.id === completed.asset.id, 'resumable_completion_not_idempotent')
  passed('actual_resumable_upload_foreign_denial_completion_and_idempotent_retry')
  const { queueTrackAudio } = await import('/app/src/server/services/audio-service.ts')
  const actor = await db.user.findUnique({ where: { id: saved.accounts[0].id } })
  const previousTrack = await db.track.findUnique({ where: { id: saved.trackId }, include: { previewAsset: true } })
  const queued = previousTrack?.previewAsset?.status === 'READY' ? null : await queueTrackAudio(actor, saved.trackId, saved.assetId)
  const track = await waitFor(async () => {
    const row = await db.track.findUnique({ where: { id: saved.trackId }, include: { previewAsset: true } })
    return row?.previewAsset?.status === 'READY' ? row : null
  }, 'queued_audio_worker_not_completed')
  const previewBytes = await storage.get(track.previewAsset.storageKey)
  const job = await waitFor(async () => {
    const row = queued ? await db.jobRecord.findUnique({ where: { id: queued.jobId } })
      : await db.jobRecord.findFirst({ where: { name: 'audio.process', status: 'SUCCEEDED',
          payload: { path: ['trackId'], equals: saved.trackId } } })
    return row?.status === 'SUCCEEDED' ? row : null
  }, 'durable_audio_job_not_acknowledged')
  proof(digest(previewBytes) === track.previewAsset.sha256 && previewBytes.length === track.previewAsset.byteSize
    && track.waveformPeaks?.peaks?.length > 0 && track.previewAsset.ownerId === saved.accounts[0].id
    && track.previewAsset.metadata?.derivedFromAssetId === saved.assetId && job.status === 'SUCCEEDED', 'queued_derivative_readback_failed')
  passed('durable_real_worker_completed_with_existing_derivative_checksum_waveform_and_owner')
  await db.track.update({ where: { id: saved.trackId }, data: { status: 'PUBLISHED', publishedAt: new Date() } })
  const previousOrders = await db.order.count({ where: { buyerId: saved.accounts[1].id } })
  proof(previousOrders <= 1, 'duplicate_synthetic_orders')
  if (!previousOrders) {
    const cart = await request('/api/cart/items', { method: 'POST', json: { kind: 'TRACK_LICENCE', trackId: saved.trackId, optionId: saved.optionId } }, saved.sessions[1])
    proof(cart.status === 200, 'simulated_cart_failed')
    const checkout = await request('/api/checkout', { method: 'POST', json: { billingName: 'Synthetic buyer', billingCountry: 'DE' } }, saved.sessions[1])
    proof(checkout.status === 201, 'simulated_checkout_failed')
  }
  const order = await waitFor(async () => {
    const rows = await db.order.findMany({ where: { buyerId: saved.accounts[1].id }, include: { payments: true, items: true } })
    return rows.length === 1 && ['PAID', 'PROCESSING', 'DELIVERED', 'COMPLETED'].includes(rows[0].status)
      && rows[0].paidAt && rows[0].payments.some(payment => payment.status === 'SUCCEEDED') ? rows[0] : null
  }, 'simulated_order_not_paid')
  const licence = await waitFor(async () => {
    const rows = await db.licence.findMany({ where: { holderId: saved.accounts[1].id, trackId: saved.trackId } })
    return rows.length === 1 && rows[0].status === 'ACTIVE' ? rows[0] : null
  }, 'simulated_fulfilment_missing')
  proof(order.payments.length === 1 && order.payments[0].status === 'SUCCEEDED' && order.payments[0].provider === 'simulated'
    && licence.orderItemId === order.items[0].id, 'simulated_financial_ownership_mismatch')
  const { buildSimulatedWebhook, decodeSimulatedRef } = await import('/app/src/lib/payments/simulated-provider.ts')
  const payment = order.payments[0], decoded = decodeSimulatedRef(payment.providerRef)
  const delivery = buildSimulatedWebhook({ type: 'payment.succeeded', providerRef: payment.providerRef, amountMinor: decoded.amountMinor, currency: decoded.currency })
  const replay = await request('/api/webhooks/payments', { method: 'POST', body: delivery.body,
    headers: { 'content-type': 'application/json', 'x-roro-signature': delivery.signatureHeader } })
  proof(replay.status === 200 && JSON.parse(replay.body).duplicate === true
    && await db.licence.count({ where: { orderItemId: licence.orderItemId } }) === 1
    && await db.order.count({ where: { buyerId: saved.accounts[1].id } }) === 1, 'simulated_payment_replay_duplicated_fulfilment')
  saved.checked = true; saved.orderId = order.id; saved.licenceId = licence.id; saved.uploadedAssetIds = [uploadAsset.id, completed.asset.id]
  await save(saved)
  passed('real_simulated_checkout_signed_webhook_idempotent_order_payment_licence_readback')
}

async function copilot(expected) {
  const saved = await state(); proof(saved.sessions?.length === 2, 'website_sessions_required')
  const path = '/api/dj-bot/api/v1/auth/me'
  const owner = await request(path, {}, saved.sessions[0])
  if (expected === 'off') {
    proof(owner.status === 503 && JSON.parse(owner.body).code === 'copilot_disabled', 'copilot_default_not_disabled')
    passed('copilot_disabled_without_breaking_existing_website_session'); return
  }
  const foreign = await request(path, {}, saved.sessions[1])
  proof(foreign.status === 403 && JSON.parse(foreign.body).code === 'beta_not_approved', 'copilot_foreign_beta_allowed')
  if (expected === 'failclosed') {
    proof(owner.status === 503, 'unavailable_copilot_did_not_fail_closed')
    passed('enabled_unavailable_copilot_fails_closed_foreign_beta_denied'); return
  }
  proof(owner.status === 200 && JSON.parse(owner.body).user.id, 'simulated_copilot_auth_failed')
  const sessionId = 'release-' + randomUUID()
  const response = await request('/api/dj-bot/api/v1/chat/stream', { method: 'POST', json: {
    session_id: sessionId, role: 'musician', message: 'What notes are in C major triad?', web: false,
    client_turn_id: randomUUID(), steerable: true } }, saved.sessions[0])
  proof(response.status === 200, 'simulated_copilot_stream_transport_failed')
  const events = response.body.toString().trim().split('\n').map(line => JSON.parse(line))
  const final = events.find(item => item.type === 'done')?.response
  proof(final && /\bC\b/.test(final.reply) && /\bE\b/.test(final.reply) && /\bG\b/.test(final.reply)
    && final.tool_evidence?.length > 0 && !events.some(item => item.type === 'error'), 'simulated_copilot_computed_answer_missing')
  const restored = await request('/api/dj-bot/api/v1/sessions/' + sessionId, {}, saved.sessions[0])
  // Exercise ownership behind the beta gate, then withdraw only this fixture
  // grant. A pre-gate 403 alone would not verify conversation isolation.
  const foreignGrant = await db.featureFlag.create({ data: { key: 'DJ_COPILOT_BETA_USER:' + saved.accounts[1].id,
    description: 'Temporary synthetic ownership negative control', isEnabled: true, rolloutPercent: 100 } })
  let denied
  try { denied = await request('/api/dj-bot/api/v1/sessions/' + sessionId, {}, saved.sessions[1]) }
  finally { await db.featureFlag.delete({ where: { key: foreignGrant.key } }) }
  const history = JSON.parse(restored.body)
  proof(restored.status === 200 && history.messages.length === 2 && history.messages[1].content === final.reply
    && denied.status === 404, 'simulated_copilot_history_or_foreign_isolation_failed')
  saved.copilotSessionId = sessionId; await save(saved)
  passed('packaged_simulated_copilot_existing_login_ndjson_computed_facts_history_foreign_denial')
}

async function logout() {
  const saved = await state()
  const result = await request('/api/auth/signout', { method: 'POST' }, saved.sessions[0])
  proof(result.status === 204, 'website_logout_failed')
  proof((await request('/api/assets/' + saved.assetId, {}, saved.sessions[0])).status === 404, 'logout_private_media_still_allowed')
  proof((await request('/api/dj-bot/api/v1/auth/me', {}, saved.sessions[0])).status === 401, 'logout_copilot_still_allowed')
  passed('logout_copied_cookie_private_media_and_copilot_denied')
}

async function readback() {
  const saved = await state()
  proof(await db.user.count() === 2 && digest(await storage.get(saved.key)) === saved.sha256, 'original_synthetic_rows_or_media_changed')
  proof((await db.payout.findUnique({ where: { id: saved.payoutId } }))?.status === 'PAID', 'baseline_simulated_financial_row_lost')
  if (saved.checked) proof(await db.order.count() === 1 && await db.licence.count() === 1, 'simulated_financial_replay_count_changed')
  passed('readback_two_accounts_original_master_and_simulated_financial_records_preserved')
}

try {
  const modes = { baseline, seed, 'migration-readback': migrationReadback, check, 'copilot-off': () => copilot('off'),
    'copilot-failclosed': () => copilot('failclosed'), 'copilot-on': () => copilot('on'), logout, readback }
  proof(Object.hasOwn(modes, mode), 'unsupported_fixture_mode')
  await modes[mode]()
  console.log(JSON.stringify({ stage: mode, synthetic_only: true, checks, passed: true, real_inference: false,
    browser_playback_verified: false, physical_device_verified: false }))
} catch (error) {
  console.error(JSON.stringify({ fixture_failed: true, category: error instanceof FixtureFailure ? error.message : 'fixture_internal_error', completed_checks: checks }))
  process.exitCode = 1
} finally {
  const { closeQueue } = await import('/app/src/lib/queue/index.ts')
  await closeQueue(); await db.$disconnect()
}
