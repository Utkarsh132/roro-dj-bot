import { strict as assert } from 'node:assert'
import { webcrypto } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { TheoryEvidence } from '../src/TheoryEvidence'
import type { ChatResponse } from '../src/types'

// The wrapper binds the one repository fixture to an absolute path. No fixture
// content is copied into this integration and no live service is contacted.
declare const __RORO_SHARED_THEORY_FIXTURE__: string
const fixture = JSON.parse(readFileSync(__RORO_SHARED_THEORY_FIXTURE__, 'utf8'))
const response = fixture.response as ChatResponse
const evidence = response.tool_evidence!
assert.equal(evidence.length, 4)
const html = renderToStaticMarkup(<TheoryEvidence results={evidence} />)
assert(html.includes('Verified calculations (4)'))
assert(html.includes('B♭ minor: B♭, D♭, F.'))
assert(html.includes('80 seconds'))
assert(html.includes('BPM counts quarter notes.'))
assert(html.includes('Needs input') && html.includes('Unsupported'))
assert(!html.includes('<script>') && html.includes('&lt;script&gt;'))
assert.equal(renderToStaticMarkup(<TheoryEvidence results={fixture.legacy_response.tool_evidence ?? []} />), '')

async function verifyTransport() {
  const originalFetch = globalThis.fetch
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const mockWindow = Object.assign(new EventTarget(), { location: { origin: 'http://localhost:3000', search: '' } })
  Object.assign(globalThis, { window: mockWindow, document: { cookie: 'roro_csrf=fixture-csrf' } })
  if (!globalThis.crypto) Object.defineProperty(globalThis, 'crypto', { value: webcrypto })
  // Dynamic import occurs after the synthetic website context exists. This is
  // the real legacy website API module, with its existing website-only auth.
  const api = await import('../src/api')
  let chatRequests = 0
  let visible = ''
  try {
    assert.equal(api.API_URL, 'http://localhost:3000/api/dj-bot')
    globalThis.fetch = (async () => new Response(JSON.stringify({ user: { id: 'fixture-owner', username: 'fixture' },
      expires_at: '2099-01-01', csrf_token: null, access_token: null }), { status: 200 })) as typeof fetch
    await api.currentUser()
    globalThis.fetch = (async (_url: RequestInfo | URL, options: RequestInit = {}) => {
      chatRequests++
      assert.equal(options.credentials, 'include')
      assert.equal(new Headers(options.headers).get('x-roro-csrf'), 'fixture-csrf')
      return new Response(JSON.stringify({ type: 'delta', text: response.reply }) + '\n' +
        JSON.stringify({ type: 'done', response }) + '\n', { status: 200 })
    }) as typeof fetch
    const completed = await api.streamChat('fixture-theory', 'musician', 'Fixture question', text => { visible += text })
    assert.deepEqual(completed.tool_evidence, evidence)
    assert.equal(completed.quality?.status, 'fallback')
    assert.equal(visible, response.reply)
    globalThis.fetch = (async () => new Response(JSON.stringify(fixture.history), { status: 200 })) as typeof fetch
    const restored = await api.getSession('fixture-theory')
    assert.deepEqual(restored?.messages.at(-1)?.tool_evidence, evidence)
    assert.equal(restored?.messages.at(-1)?.content, completed.reply)
    globalThis.fetch = (async () => new Response(JSON.stringify(fixture.legacy_history), { status: 200 })) as typeof fetch
    assert.deepEqual((await api.getSession('fixture-theory'))?.messages.at(-1)?.tool_evidence ?? [], [])
    assert.equal(chatRequests, 1)
  } finally {
    api.clearAuthentication()
    globalThis.fetch = originalFetch
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow)
    else Reflect.deleteProperty(globalThis, 'window')
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument)
    else Reflect.deleteProperty(globalThis, 'document')
  }
  console.log('PASS: Actual legacy evidence renderer/API; shared fixture, inert text, stream done/history preservation, fallback and legacy absence.')
}
verifyTransport().catch(error => { console.error(error); process.exitCode = 1 })
