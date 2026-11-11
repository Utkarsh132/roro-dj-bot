// Only the labelled no-egress synthetic staging container executes this file.
import https from 'node:https'
import { rootCertificates } from 'node:tls'
import { readFile, writeFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
const mode = process.argv[2]
const statePath = '/readiness/state.json'
const origin = 'https://website.readiness.test:18443'
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const completedChecks = []
class FixtureAssertion extends Error {}

async function database() {
  const parsed = new URL(process.env.DATABASE_URL)
  if (parsed.hostname !== 'postgres' || parsed.pathname !== '/readiness_synthetic') throw Error('Fixture database refused.')
  const { db } = await import('/app/src/lib/db.ts')
  const rows = await db.$queryRaw`SELECT current_database() AS name`
  if (rows[0].name !== 'readiness_synthetic') throw Error('Fixture database identity refused.')
  return db
}

async function seed() {
  const db = await database()
  try {
    if (await db.user.count() || await db.asset.count() || await db.payout.count()) throw Error('Fixture must start empty.')
    const { hashPassword } = await import('/app/src/lib/crypto.ts')
    const { getStorage } = await import('/app/src/lib/storage/index.ts')
    const password = randomUUID() + randomUUID()
    const passwordHash = await hashPassword(password)
    const accounts = []
    for (const name of ['owner', 'foreign']) {
      const suffix = randomUUID().replaceAll('-', '').slice(0, 12)
      const handle = `ready${name}${suffix}`
      accounts.push(await db.user.create({ data: { email: `${handle}@fixture.invalid`, emailNormalized: `${handle}@fixture.invalid`,
        handle, handleDisplay: handle, handleConfusable: handle, displayName: `Synthetic ${name}`,
        passwordHash, role: 'BOTH', status: 'ACTIVE', emailVerifiedAt: new Date(), profile: { create: {} } } }))
    }
    const bytes = Buffer.alloc(4044); bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8)
    bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22)
    bytes.writeUInt32LE(8000, 24); bytes.writeUInt32LE(16000, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34)
    bytes.write('data', 36); bytes.writeUInt32LE(4000, 40)
    const storage = getStorage(), key = `synthetic/${randomUUID()}.wav`
    const stored = await storage.put(key, bytes, { contentType: 'audio/wav' })
    const asset = await db.asset.create({ data: { ownerId: accounts[0].id, purpose: 'AUDIO_MASTER', visibility: 'PRIVATE', status: 'READY',
      storageKey: key, storageBucket: stored.bucket, sha256: digest(bytes), byteSize: bytes.length, mimeType: 'audio/wav', originalName: 'synthetic-only.wav' } })
    const payout = await db.payout.create({ data: { userId: accounts[0].id, amountMinor: 100, currency: 'EUR',
      status: 'PAID', periodStart: new Date('2026-01-01T00:00:00Z'), periodEnd: new Date('2026-01-02T00:00:00Z'),
      paidAt: new Date(), reference: 'SIMULATED-RESTORE-NO-PAYMENT' } })
    for (const row of [{ key: 'DJ_COPILOT', isEnabled: true, rolloutPercent: 100 },
      ...accounts.map(account => ({ key: 'DJ_COPILOT_BETA_USER:' + account.id, isEnabled: true, rolloutPercent: 100 }))]) {
      await db.featureFlag.create({ data: { ...row, description: 'Synthetic readiness fixture' } })
    }
    await writeFile(statePath, JSON.stringify({ password, accounts: accounts.map(({ id, email }) => ({ id, email })),
      assetId: asset.id, key, sha256: digest(bytes), byteSize: bytes.length, payoutId: payout.id }), { mode: 0o600, flag: 'wx' })
    return { synthetic_accounts: 2, private_asset: true, simulated_paid_record: true, no_actual_payment: true }
  } finally { await db.$disconnect() }
}

function request(path, options = {}, tls = {}) {
  return new Promise((resolve, reject) => {
    const started = performance.now()
    const req = https.request(origin + path, { ca: tls.ca, rejectUnauthorized: true, method: options.method || 'GET',
      headers: options.headers || {}, ...tls }, res => {
      const chunks = []; let bytes = 0
      res.on('data', chunk => { bytes += chunk.length; if (bytes > 512 * 1024) { req.destroy(Error('Response budget exceeded.')); return }; chunks.push(chunk) })
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks), ms: Math.round(performance.now() - started) }))
    })
    req.setTimeout(15_000, () => req.destroy(Error('Fixture request deadline.')))
    req.on('error', reject)
    req.end(options.body)
  })
}

function requireProof(value, category) { if (!value) throw new FixtureAssertion(category) }

async function acceptFeedback(state, tls, passed) {
  const input = { submissionKey: randomUUID(), category: 'BUG', title: 'Synthetic rollback preservation',
    description: 'Synthetic fixture feedback accepted before code rollback; no personal information.',
    pagePath: '', steps: '', expected: '', device: '', website: '' }
  const body = JSON.stringify(input)
  const options = { method: 'POST', body, headers: { 'content-type': 'application/json',
    'content-length': Buffer.byteLength(body), Origin: origin, Cookie: state.sessions[0].cookie,
    'x-roro-csrf': state.sessions[0].csrf } }
  const accepted = await request('/api/feedback', options, tls)
  requireProof(accepted.status === 201, 'synthetic_feedback_not_accepted')
  const receipt = JSON.parse(accepted.body)
  requireProof(receipt.feedback?.accepted === true && typeof receipt.feedback.id === 'string', 'feedback_receipt_invalid')
  const replay = await request('/api/feedback', options, tls)
  requireProof(replay.status === 201 && JSON.stringify(JSON.parse(replay.body)) === JSON.stringify(receipt), 'feedback_replay_receipt_changed')
  const db = await database()
  try {
    const rows = await db.$queryRaw`SELECT to_jsonb(f) AS row, to_jsonb(f)::text AS canonical FROM public."Feedback" f WHERE f."submissionKey"=${input.submissionKey}`
    requireProof(rows.length === 1, 'feedback_replay_duplicated')
    const saved = rows[0].row
    requireProof(saved.id === receipt.feedback.id && saved.submitterUserId === state.accounts[0].id
      && saved.status === 'OPEN' && /^[a-f0-9]{64}$/.test(saved.submissionHash)
      && Object.entries(input).filter(([key]) => key !== 'website').every(([key, value]) => saved[key] ===
        (['pagePath', 'steps', 'expected', 'device'].includes(key) && value === '' ? null : value)), 'feedback_persisted_content_mismatch')
    // Retain the complete canonical row privately, including content/ownership,
    // hashes and timestamps. Older images need no Feedback Prisma delegate.
    state.feedback = { id: receipt.feedback.id, canonical: rows[0].canonical }
  } finally { await db.$disconnect() }
  passed('feedback_real_api_blank_optional_fields_csrf_origin_and_exact_idempotent_receipt')
}

async function probe(stage) {
  const state = JSON.parse(await readFile(statePath, 'utf8'))
  const ca = await readFile('/certs/ca.pem')
  const tls = { ca }
  const report = { stage, actual_website_image: true, public_domain_verified: false, physical_device: false, checks: [] }
  function passed(name) { report.checks.push({ name, passed: true }); completedChecks.push(name) }
  const health = await request('/api/health', {}, tls)
  requireProof(health.status === 200 && JSON.parse(health.body).status === 'ok', 'website_health_not_ready'); passed('real_database_health')
  if (stage === 'first') {
    let rejected = false
    // The website intentionally has NODE_EXTRA_CA_CERTS for its service TLS.
    // Override only this negative-control client with the original public roots.
    try { await request('/api/health', {}, { ca: rootCertificates }) } catch { rejected = true }
    requireProof(rejected, 'untrusted_ca_accepted'); passed('untrusted_ca_rejected')
    rejected = false
    try { await request('/api/health', {}, { ca, servername: 'wrong.readiness.test' }) } catch { rejected = true }
    requireProof(rejected, 'wrong_hostname_accepted'); passed('wrong_hostname_rejected')
    const foreignHost = await request('/api/health', { headers: { Host: 'wrong.readiness.test:18443' } },
      { ca, servername: 'website.readiness.test' })
    requireProof(foreignHost.status === 421, 'foreign_host_accepted'); passed('foreign_host_rejected')
    const introspection = await request('/api/internal/dj/session', { method: 'POST' }, tls)
    requireProof(introspection.status === 403, 'browser_peer_introspection_accepted'); passed('introspection_peer_denied')
    state.sessions = []
    for (const account of state.accounts) {
      const body = JSON.stringify({ email: account.email, password: state.password })
      const login = await request('/api/auth/signin', { method: 'POST', body,
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), Origin: origin,
          'x-forwarded-for': '8.8.8.8', 'x-roro-client-ip': '8.8.8.8', 'x-forwarded-proto': 'http' } }, tls)
      requireProof(login.status === 200 && JSON.parse(login.body).user.id === account.id, 'website_signin_failed')
      const cookies = login.headers['set-cookie'] || []
      requireProof(cookies.some(value => /^roro_session=/.test(value) && /; Secure/i.test(value) && /; HttpOnly/i.test(value) && /; SameSite=lax/i.test(value)), 'insecure_session_cookie')
      requireProof(cookies.some(value => /^roro_csrf=/.test(value) && /; Secure/i.test(value)), 'insecure_csrf_cookie')
      state.sessions.push({ cookie: cookies.map(value => value.split(';')[0]).join('; '), csrf: cookies.find(value => /^roro_csrf=/.test(value)).split(';')[0].slice('roro_csrf='.length) })
    }
    passed('two_real_secure_same_site_website_logins')
    await acceptFeedback(state, tls, passed)
    await writeFile(statePath, JSON.stringify(state), { mode: 0o600 })
  }
  const owned = await request('/api/assets/' + state.assetId, { headers: { Cookie: state.sessions[0].cookie } }, tls)
  requireProof(owned.status === 200 && owned.body.length === state.byteSize && digest(owned.body) === state.sha256, 'owned_private_bytes_mismatch')
  requireProof(/no-store/.test(owned.headers['cache-control'] || ''), 'private_bytes_cached'); passed('private_owner_exact_bytes_no_store')
  for (const cookie of ['', state.sessions[1].cookie]) {
    const denied = await request('/api/assets/' + state.assetId, { headers: cookie ? { Cookie: cookie } : {} }, tls)
    requireProof(denied.status === 404, 'foreign_or_guest_private_bytes_allowed')
  }
  passed('guest_and_foreign_private_denial')
  const ranged = await request('/api/assets/' + state.assetId, { headers: { Cookie: state.sessions[0].cookie, Range: 'bytes=0-63' } }, tls)
  requireProof(ranged.status === 206 && ranged.body.length === 64 && ranged.body.equals(owned.body.subarray(0, 64)), 'range_bytes_mismatch'); passed('authorized_exact_range')
  if (stage === 'rollback') {
    const held = await request('/api/dj-bot/api/v1/auth/me', { headers: { Cookie: state.sessions[0].cookie } }, tls)
    requireProof(held.status === 503 && /no-store/.test(held.headers['cache-control'] || ''), 'rollback_copilot_containment_failed')
    passed('copilot_held_disabled_during_rollback')
    const logout = await request('/api/auth/signout', { method: 'POST', headers: { Cookie: state.sessions[0].cookie,
      Origin: origin, 'x-roro-csrf': state.sessions[0].csrf } }, tls)
    requireProof(logout.status === 204, 'signout_failed')
    const denied = await request('/api/assets/' + state.assetId, { headers: { Cookie: state.sessions[0].cookie } }, tls)
    requireProof(denied.status === 404, 'revoked_cookie_accepted'); passed('logout_and_copied_cookie_denied')
  }
  report.total_checks = report.checks.length
  return report
}

async function readback() {
  const state = JSON.parse(await readFile(statePath, 'utf8')), db = await database()
  try {
    const { getStorage } = await import('/app/src/lib/storage/index.ts')
    const { pseudonymise } = await import('/app/src/lib/crypto.ts')
    const asset = await db.asset.findUnique({ where: { id: state.assetId } })
    const payout = await db.payout.findUnique({ where: { id: state.payoutId } })
    const source = await getStorage().get(state.key)
    requireProof(asset?.status === 'READY' && asset.ownerId === state.accounts[0].id && digest(source) === state.sha256, 'accepted_media_lost')
    requireProof(payout?.status === 'PAID' && payout.amountMinor === 100 && payout.userId === state.accounts[0].id, 'accepted_financial_record_lost')
    const schema = await db.$queryRaw`SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='UploadReservation' AND column_name='settledKeys'`
    requireProof(schema.length === 1, 'additive_schema_lost')
    const feedback = await db.$queryRaw`SELECT to_jsonb(f)::text AS canonical FROM public."Feedback" f WHERE f.id=${state.feedback.id}`
    requireProof(feedback.length === 1 && feedback[0].canonical === state.feedback.canonical, 'accepted_feedback_row_lost_or_changed')
    const sessions = await db.session.findMany({ where: { userId: { in: state.accounts.map(row => row.id) } } })
    const trustedPeer = pseudonymise('session-ip', '10.253.47.4')
    requireProof(sessions.length >= 2 && sessions.every(row => row.ipHash === trustedPeer), 'proxy_peer_spoofing')
    return { accepted_media_preserved: true, seeded_simulated_financial_record_preserved: true,
      accepted_feedback_complete_row_preserved: true, additive_schema_preserved: true,
      original_two_accounts_preserved: await db.user.count() === 2, trusted_peer_overwrite_verified: true }
  } finally { await db.$disconnect() }
}

try {
  const result = mode === 'seed' ? await seed() : mode === 'readback' ? await readback() : await probe(mode)
  process.stdout.write(JSON.stringify(result))
} catch (error) {
  // Export only fixed assertion names/known transport codes. Private cookie,
  // password, database rows, request bodies and exception messages stay hidden.
  const transports = new Set(['ENOTFOUND','ECONNREFUSED','ECONNRESET','ETIMEDOUT','ERR_TLS_CERT_ALTNAME_INVALID','UNABLE_TO_VERIFY_LEAF_SIGNATURE','SELF_SIGNED_CERT_IN_CHAIN'])
  const category = error instanceof FixtureAssertion ? error.message
    : transports.has(error?.code) ? 'transport_' + error.code.toLowerCase() : 'fixture_internal_error'
  process.stderr.write(JSON.stringify({ readiness_fixture_failure: true, category, completed_checks: completedChecks })+'\n')
  process.exitCode = 1
}
