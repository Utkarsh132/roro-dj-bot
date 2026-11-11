import { strict as assert } from 'node:assert'
import { webcrypto } from 'node:crypto'

// Synthetic sessions and files only. The website's httpOnly session is never
// read by this client; the readable, session-bound CSRF cookie is echoed.
const mockWindow = Object.assign(new EventTarget(), { location: { origin: 'http://localhost:3000' } })
Object.assign(globalThis, { window: mockWindow, document: { cookie: 'roro_csrf=fixture-csrf-a' } })
if (!globalThis.crypto) Object.defineProperty(globalThis, 'crypto', { value: webcrypto })
const identity = { user: { id: 'fixture-owner-a', username: 'fixture-a' }, csrf_token: null, access_token: null, expires_at: '2099-01-01T00:00:00Z' }
const answer = { reply: 'Synthetic accepted reply', sources: [{ marker: '[1]', title: 'Synthetic source' }], audio_evidence: [{ analysis_id: 'fixture-analysis' }] }
let calls: { url: string; options: RequestInit }[] = []
let expired = 0
let unavailable = 0
let policyUnavailable = 0
function mock(body: unknown, status = 200) {
  globalThis.fetch = (async (url: RequestInfo | URL, options: RequestInit = {}) => {
    calls.push({ url: String(url), options })
    return new Response(status === 204 ? null : JSON.stringify(body), { status })
  }) as typeof fetch
}
function cookie(value: string) { (globalThis as unknown as { document: { cookie: string } }).document.cookie = value }

async function verify() {
  const api = await import('../src/api')
  mockWindow.addEventListener(api.AUTH_EXPIRED_EVENT, () => { expired++ })
  mockWindow.addEventListener(api.AUTH_UNAVAILABLE_EVENT, () => { unavailable++ })
  mockWindow.addEventListener(api.COPILOT_UNAVAILABLE_EVENT, () => { policyUnavailable++ })
  const authenticate = async (session = identity, value = 'fixture-csrf-a') => {
    cookie(`roro_csrf=${value}`); mock(session); await api.currentUser(); calls = []
  }
  try {
    api.clearAuthentication(); calls = []
    await assert.rejects(api.listSessions(), api.AuthenticationError)
    assert.equal(calls.length, 0, 'no signed-out private request')
    await authenticate()
    assert.equal(api.websiteSessionChanged(), false)
    mock(answer); await api.sendChat('fixture-session', 'dj', 'Synthetic prompt', undefined, null, 'fixture-turn')
    const headers = new Headers(calls.at(-1)!.options.headers)
    assert.equal(headers.get('x-roro-csrf'), 'fixture-csrf-a')
    assert.equal(headers.get('x-csrf-token'), null)
    assert.equal(calls.at(-1)!.options.credentials, 'include')
    mock({ sessions: [] }); await api.listSessions(); assert.equal(new Headers(calls.at(-1)!.options.headers).has('x-roro-csrf'), false)

    // Expired signed transport proofs, DB outages and rate limits do not prove
    // website logout. Keep identity, pause private work, then verify afresh.
    for (const failure of [
      { status: 503, body: { code: 'auth_unavailable', detail: 'Proof deadline elapsed' } },
      { status: 429, body: { detail: 'Synthetic rate limit' } },
      { status: 200, body: { user: null } },
    ]) {
      const before = unavailable
      mock(failure.body, failure.status)
      await assert.rejects(api.currentUser(), api.AuthenticationVerificationUnavailableError)
      assert.equal(unavailable, before + 1); assert.equal(expired, 0)
      assert.equal(api.websiteSessionChanged(), false, 'outage keeps the existing website identity')
      const pausedCalls = calls.length
      await assert.rejects(api.sendChat('fixture-session', 'dj', 'Retained synthetic draft'), api.AuthenticationVerificationUnavailableError)
      await assert.rejects(api.getAudioAnalysis('synthetic-analysis'), api.AuthenticationVerificationUnavailableError)
      assert.equal(calls.length, pausedCalls, 'cached identity never authorizes paused private calls')
      mock(identity); assert.equal((await api.currentUser())?.user.id, identity.user.id)
      mock(answer); await api.sendChat('fixture-session', 'dj', 'Retained synthetic draft')
      assert.equal(new Headers(calls.at(-1)!.options.headers).get('x-roro-csrf'), 'fixture-csrf-a')
    }
    globalThis.fetch = (async () => { throw new TypeError('Synthetic network interruption') }) as typeof fetch
    await assert.rejects(api.currentUser(), api.AuthenticationVerificationUnavailableError)
    assert.equal(expired, 0)
    await authenticate()
    globalThis.fetch = (async () => new Response(JSON.stringify({ type: 'error', code: 'auth_unavailable', message: 'Synthetic verification outage' }) + '\n')) as typeof fetch
    await assert.rejects(api.streamChat('fixture-session', 'dj', 'Retained synthetic draft', () => {}), api.AuthenticationVerificationUnavailableError)
    assert.equal(expired, 0)
    await assert.rejects(api.listSessions(), api.AuthenticationVerificationUnavailableError)
    await authenticate()

    // A valid website identity can lose beta approval or Copilot availability.
    // Neither condition reports logout, and cached identity grants no access.
    for (const failure of [
      { status: 403, code: 'beta_not_approved' },
      { status: 503, code: 'copilot_disabled' },
    ]) {
      const previousExpired = expired
      const previousPolicy = policyUnavailable
      mock({ code: failure.code, detail: 'Synthetic policy withdrawal; draft retained' }, failure.status)
      await assert.rejects(api.currentUser(), api.CopilotAccessError)
      assert.equal(policyUnavailable, previousPolicy + 1)
      assert.equal(expired, previousExpired, 'policy withdrawal is not website logout')
      assert.equal(api.websiteSessionChanged(), false, 'policy retains website identity')
      const blockedCalls = calls.length
      await assert.rejects(api.sendChat('fixture-session', 'dj', 'Retained synthetic draft'), api.CopilotAccessError)
      await assert.rejects(api.listSessions(), api.CopilotAccessError)
      assert.equal(calls.length, blockedCalls, 'policy blocks private calls until recheck')
      mock(identity); await api.currentUser()
      mock(answer); await api.sendChat('fixture-session', 'dj', 'Retained synthetic draft')
      globalThis.fetch = (async () => new Response(JSON.stringify({ type: 'error', code: failure.code,
        message: 'Synthetic in-flight policy withdrawal' }) + '\n')) as typeof fetch
      await assert.rejects(api.streamChat('fixture-session', 'dj', 'Retained synthetic draft', () => {}), api.CopilotAccessError)
      assert.equal(expired, previousExpired)
      await assert.rejects(api.listSessions(), api.CopilotAccessError)
      await authenticate()
    }

    const previousCalls = calls.length
    cookie('roro_csrf=fixture-csrf-b'); assert.equal(api.websiteSessionChanged(), true)
    await assert.rejects(api.getSession('fixture-session'), api.AuthenticationError)
    assert.equal(calls.length, previousCalls, 'changed account does not fetch old UI references as the new user')
    assert.equal(expired, 1)
    await authenticate({ ...identity, user: { id: 'fixture-owner-b', username: 'fixture-b' } }, 'fixture-csrf-b')
    mock(answer); await api.sendChat('fixture-b', 'dj', 'Synthetic B prompt')
    assert.equal(new Headers(calls.at(-1)!.options.headers).get('x-roro-csrf'), 'fixture-csrf-b')

    // A response from account A cannot overwrite account B after cookie rotation.
    await authenticate()
    let resolveOld: (response: Response) => void = () => {}
    let oldSignal: AbortSignal | null | undefined
    globalThis.fetch = ((_url: RequestInfo | URL, options: RequestInit = {}) => {
      oldSignal = options.signal; return new Promise(resolve => { resolveOld = resolve })
    }) as typeof fetch
    const old = assert.rejects(api.sendChat('fixture-a', 'dj', 'Synthetic old prompt'), error => (error as Error).name === 'AbortError')
    await authenticate({ ...identity, user: { id: 'fixture-owner-b', username: 'fixture-b' } }, 'fixture-csrf-b')
    assert(oldSignal?.aborted)
    resolveOld(new Response(JSON.stringify(answer))); await old

    await authenticate()
    let visible = ''; const stages: string[] = []
    globalThis.fetch = (async () => new Response([
      { type: 'status', stage: 'validating' }, { type: 'delta', text: answer.reply }, { type: 'done', response: answer },
    ].map(event => JSON.stringify(event)).join('\n') + '\n')) as typeof fetch
    const streamed = await api.streamChat('fixture-session', 'dj', 'Synthetic prompt', text => { visible += text }, undefined, null, stage => stages.push(stage))
    assert.equal(visible, answer.reply); assert.deepEqual(stages, ['validating']); assert.deepEqual(streamed.sources, answer.sources); assert.deepEqual(streamed.audio_evidence, answer.audio_evidence)
    globalThis.fetch = (async () => new Response(JSON.stringify({ type: 'auth_error', code: 'auth_expired', message: 'Website session ended' }) + '\n')) as typeof fetch
    await assert.rejects(api.streamChat('fixture-session', 'dj', 'Synthetic prompt', () => {}), api.AuthenticationError)
    assert.equal(expired, 2)

    await authenticate()
    let aborted = false
    globalThis.fetch = (async (url: RequestInfo | URL, options: RequestInit = {}) => {
      calls.push({ url: String(url), options })
      if (String(url).endsWith('/api/auth/signout')) return new Response(null, { status: 204 })
      return new Response(new ReadableStream({ start(controller) { options.signal?.addEventListener('abort', () => { aborted = true; controller.error(new DOMException('cancelled', 'AbortError')) }) } }))
    }) as typeof fetch
    const interrupted = assert.rejects(api.streamChat('fixture-session', 'dj', 'Synthetic prompt', () => {}), error => (error as Error).name === 'AbortError')
    await Promise.resolve(); await api.logout(); await interrupted
    assert(aborted); assert.equal(calls.at(-1)!.url, 'http://localhost:3000/api/auth/signout')
    assert.equal(new Headers(calls.at(-1)!.options.headers).get('x-roro-csrf'), 'fixture-csrf-a')
    await assert.rejects(api.listSessions(), api.AuthenticationError)
    mock({ detail: 'Temporary outage' }, 503); await assert.rejects(api.logout(), /could not be confirmed/)

    await authenticate(); cookie('')
    const count = calls.length
    await assert.rejects(api.analyzeAudio(new File(['synthetic'], 'fixture.wav')), api.AuthenticationError)
    assert.equal(calls.length, count, 'website signout prevents audio uploads immediately')
    mock({ code: 'auth_required', detail: 'Sign in' }, 401); assert.equal(await api.currentUser(), null)
    await assert.rejects(api.listSessions(), api.AuthenticationError)
    console.log('PASS: website identity without another login, website CSRF, unavailable proof/network/rate-limit isolation, beta approval and independent Copilot stop without logout, paused private calls and verified recovery, missing/rotated cookie isolation, stale response rejection, accepted stream evidence, NDJSON unavailable/policy/expiry, signout abort/revocation request and failure handling.')
  } finally { api.clearAuthentication() }
}
verify().catch(error => { console.error(error); process.exitCode = 1 })
