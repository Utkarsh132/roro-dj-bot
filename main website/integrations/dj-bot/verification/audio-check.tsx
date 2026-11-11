import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { AudioEvidenceCards } from '../src/AudioEvidence'
import { audioSelectionError } from '../src/audioSelection'
import type { AudioAnalysis, ChatResponse } from '../src/types'
const fixture = JSON.parse(readFileSync('../../../verification/audio-evidence.json', 'utf8'))
const response = fixture.response as ChatResponse
const analysis = fixture.analysis as AudioAnalysis
const html = renderToStaticMarkup(<AudioEvidenceCards evidence={response.audio_evidence!} />)
assert(html.includes('Measured audio evidence (1)'))
assert(html.includes('Left') && html.includes('Right'))
assert(html.includes('Coverage: partial, through 4000 Hz') && html.includes('Coverage: unavailable'))
assert(html.includes('Timestamped measurements (1)'))
assert(html.includes('not LUFS or true peaks'))
assert(html.includes('&lt;script&gt;') && !html.includes('<script>'))
for (const name of ['clip.wav', 'clip.FLAC', 'clip.ogg', 'clip.mp3', 'clip.m4a', 'clip.aac']) assert.equal(audioSelectionError({ name, size: 1 }), null)
for (const name of ['clip.webm', 'clip.mp4']) assert(audioSelectionError({ name, size: 1 })?.includes('Convert video'))
assert(audioSelectionError({ name: 'clip.wav', size: 0 })?.includes('nonempty'))
assert(audioSelectionError({ name: 'clip.wav', size: 10 * 1024 * 1024 + 1 })?.includes('10 MiB'))
Object.assign(globalThis, { window: Object.assign(new EventTarget(), { location: { origin: 'http://localhost:3000' } }), document: { cookie: 'roro_csrf=fixture-csrf' } })
async function verify() {
  const api = await import('../src/api')
  try {
    globalThis.fetch = (async () => new Response(JSON.stringify({ user: { id: 'fixture-owner', username: 'fixture' }, csrf_token: null, expires_at: '2099-01-01', access_token: null }))) as typeof fetch
    await api.currentUser()
    let options: RequestInit = {}
    globalThis.fetch = (async (_url: RequestInfo | URL, request: RequestInit = {}) => { options = request; return new Response(JSON.stringify(response)) }) as typeof fetch
    await api.sendChat('fixture-audio', 'producer', 'Review synthetic clip', undefined, { filename: 'fixture.wav', metrics: { ...analysis.metrics, rms_dbfs: 12345 }, eq_db: { '60': -3 }, playing: false, position_seconds: 2 }, 'fixture-turn', analysis.analysis_id)
    const body = JSON.parse(String(options.body))
    assert.equal(body.audio_analysis_id, analysis.analysis_id)
    assert.equal(body.studio.metrics, null)
    assert.equal(body.studio.eq_db['60'], -3); assert.equal(body.studio.position_seconds, 2)
    assert(!String(options.body).includes('12345'))
    assert.equal(new Headers(options.headers).get('x-roro-csrf'), 'fixture-csrf')
    globalThis.fetch = (async () => new Response(JSON.stringify(fixture.history))) as typeof fetch
    assert.deepEqual((await api.getSession('fixture-audio'))?.messages[0].audio_evidence, response.audio_evidence)
    globalThis.fetch = (async () => new Response(JSON.stringify(fixture.legacy_history))) as typeof fetch
    assert.deepEqual((await api.getSession('fixture-audio'))?.messages[0].audio_evidence ?? [], [])
    let aborted = false
    globalThis.fetch = (async (_url: RequestInfo | URL, request: RequestInit = {}) => new Promise((_resolve, reject) => {
      request.signal?.addEventListener('abort', () => { aborted = true; reject(new DOMException('cancelled', 'AbortError')) })
    })) as typeof fetch
    const controller = new AbortController()
    const upload = assert.rejects(api.analyzeAudio(new File(['synthetic'], 'fixture.wav'), controller.signal), error => (error as Error).name === 'AbortError')
    await Promise.resolve(); controller.abort(); await upload; assert(aborted)
    let resolveStale: (value: Response) => void = () => {}
    globalThis.fetch = (() => new Promise(resolve => { resolveStale = resolve })) as typeof fetch
    const stale = assert.rejects(api.analyzeAudio(new File(['synthetic'], 'fixture.wav')), error => (error as Error).name === 'AbortError')
    api.clearAuthentication(); resolveStale(new Response(JSON.stringify(analysis))); await stale
    console.log('PASS: supported/unsupported audio selection, owned analysis UUID, measured evidence rendering/restoration, browser EQ state preserved, numeric metrics excluded, upload Stop and stale account rejection.')
  } finally { api.clearAuthentication() }
}
verify().catch(error => { console.error(error); process.exitCode = 1 })
