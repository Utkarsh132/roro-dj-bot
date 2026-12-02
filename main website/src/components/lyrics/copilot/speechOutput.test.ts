import { afterEach, describe, expect, it, vi } from 'vitest'
import { SpeechPlayback, browserSpeechPlatform, type SpeechAudio, type SpeechManifest, type SpeechTransport } from './speechOutput'
import * as speechApi from './api'
import { authorizeSpeechJob, clearSpeechPreferences, readSpeechPreferences, writeSpeechPreferences } from './useSpokenAnswers'

class AudioFixture extends EventTarget implements SpeechAudio {
  src = ''; preload = ''; currentTime = 0; playbackRate = 1; paused = true
  plays = 0; blockOnce = false
  async play() {
    this.plays += 1
    if (this.blockOnce) { this.blockOnce = false; throw new DOMException('Gesture required', 'NotAllowedError') }
    this.paused = false
  }
  pause() { this.paused = true }
  load() {}
  removeAttribute(name: string) { if (name === 'src') this.src = '' }
}
const reference = { session_id: 'owned-session', client_turn_id: '00000000-0000-4000-8000-000000000001' }
function manifest(count = 1, complete = true): SpeechManifest {
  return { job_id: 'synthetic-job', voice: 'female', state: complete ? 'ready' : 'synthesizing', complete,
    chunks: Array.from({ length: count }, (_, index) => ({ index, url: `/api/v1/speech/jobs/synthetic-job/chunks/${index}`, duration_ms: 1000 })) }
}
function fixture(initial = manifest(), modify?: (audio: AudioFixture) => void) {
  vi.useFakeTimers()
  const audios: AudioFixture[] = []; const revoked: string[] = []; const states: string[] = []
  let count = 0
  const api: SpeechTransport = { create: vi.fn(async () => initial), status: vi.fn(async () => initial), audio: vi.fn(async () => new Blob(['synthetic-wave'], { type: 'audio/wav' })),
    cancel: vi.fn(async () => ({})), cancelRequest: vi.fn(async () => ({})), authorize: vi.fn(async () => true) }
  const controller = new SpeechPlayback(api, state => states.push(state.phase), { ...browserSpeechPlatform,
    audio: () => { const a = new AudioFixture(); modify?.(a); audios.push(a); return a },
    objectURL: () => `blob:private-${count++}`, revokeURL: url => revoked.push(url), now: () => Date.now(), id: () => '00000000-0000-4000-8000-000000000002' })
  return { api, audios, revoked, controller, states }
}
const flush = () => vi.advanceTimersByTimeAsync(0)
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('accepted-answer speech playback', () => {
  it('plays all neural chunks once in order and revokes each private URL', async () => {
    const f = fixture(manifest(2)); const done = f.controller.start(reference, 'female', 'accepted-answer')
    await flush(); expect(f.audios).toHaveLength(1); expect(f.controller.state.phase).toBe('playing')
    expect(f.api.audio).toHaveBeenCalledWith('synthetic-job', 0, expect.any(AbortSignal))
    f.audios[0].dispatchEvent(new Event('ended')); await flush()
    expect(f.audios).toHaveLength(2); expect(f.audios[0].src).toBe('')
    expect(f.api.audio).toHaveBeenLastCalledWith('synthetic-job', 1, expect.any(AbortSignal))
    f.audios[1].dispatchEvent(new Event('ended')); await done
    expect(f.controller.state.phase).toBe('ready'); expect(f.revoked).toEqual(['blob:private-0', 'blob:private-1'])
  })
  it('reports preparation after a chunk ends while the next audio is still loading', async () => {
    const f = fixture(manifest(1, false))
    let nextManifest!: (value: SpeechManifest) => void
    vi.mocked(f.api.status).mockImplementationOnce(() => new Promise(resolve => { nextManifest = resolve }))
    const done = f.controller.start(reference, 'female', 'answer')
    await flush()
    expect(f.controller.state.phase).toBe('playing')
    f.audios[0].dispatchEvent(new Event('ended')); await flush()
    expect(f.controller.state.phase).toBe('preparing')
    expect(f.audios[0].src).toBe('')
    nextManifest(manifest(2)); await flush()
    expect(f.controller.state.phase).toBe('playing')
    f.audios[1].dispatchEvent(new Event('ended')); await done
    expect(f.controller.state.phase).toBe('ready')
    expect(f.api.status).toHaveBeenCalledTimes(1)
  })
  it('offers one explicit autoplay action without repeatedly attempting playback', async () => {
    const f = fixture(manifest(), audio => { audio.blockOnce = true }); const done = f.controller.start(reference, 'female', 'answer')
    await flush(); expect(f.controller.state.phase).toBe('blocked'); expect(f.audios[0].plays).toBe(1)
    await vi.advanceTimersByTimeAsync(2200); expect(f.audios[0].plays).toBe(1)
    await f.controller.resume(); expect(f.controller.state.phase).toBe('playing'); expect(f.audios[0].plays).toBe(2)
    f.audios[0].dispatchEvent(new Event('ended')); await done
  })
  it('reads energy from the playing WAV and clears it on pauses, gaps and Stop', async () => {
    const buffer = new ArrayBuffer(44 + 2 * 24_000)
    const wav = new DataView(buffer)
    wav.setUint32(0, 0x52494646); wav.setUint32(4, buffer.byteLength - 8, true)
    wav.setUint32(8, 0x57415645); wav.setUint32(12, 0x666d7420); wav.setUint32(16, 16, true)
    wav.setUint16(20, 1, true); wav.setUint16(22, 1, true)
    wav.setUint32(24, 24_000, true); wav.setUint32(28, 48_000, true)
    wav.setUint16(32, 2, true); wav.setUint16(34, 16, true)
    wav.setUint32(36, 0x64617461); wav.setUint32(40, 2 * 24_000, true)
    for (let sample = 0; sample < 12_000; sample++) {
      wav.setInt16(44 + sample * 2, 8000 * Math.sin(2 * Math.PI * sample / 32), true)
    }
    const f = fixture()
    vi.mocked(f.api.audio).mockResolvedValue(new Blob([buffer], { type: 'audio/wav' }))
    f.controller.setAnalysisEnabled(true)
    const done = f.controller.start(reference, 'female', 'answer')
    await flush()
    const spectrum = new Uint8Array(256)
    f.audios[0].currentTime = 0.2
    expect(f.controller.readSpectrum(spectrum)).toBe(true)
    expect(spectrum.indexOf(Math.max(...spectrum))).toBe(16)
    f.controller.pause()
    expect(f.controller.readSpectrum(spectrum)).toBe(false)
    expect(spectrum.every(value => value === 0)).toBe(true)
    await f.controller.resume()
    f.audios[0].currentTime = 0.8
    expect(f.controller.readSpectrum(spectrum)).toBe(true)
    expect(spectrum.every(value => value === 0)).toBe(true)
    f.controller.stop(); await done
    expect(f.controller.readSpectrum(spectrum)).toBe(false)
    expect(f.audios[0].plays).toBe(2)
    expect(f.revoked).toEqual(['blob:private-0'])
  })
  it('pauses/resumes only audio and retains the same chunk', async () => {
    const f = fixture(); const done = f.controller.start(reference, 'female', 'answer'); await flush()
    f.controller.pause(); expect(f.audios[0].paused).toBe(true); expect(f.controller.state.phase).toBe('paused')
    await f.controller.resume(); expect(f.audios).toHaveLength(1); expect(f.audios[0].paused).toBe(false)
    f.audios[0].dispatchEvent(new Event('ended')); await done; expect(f.api.create).toHaveBeenCalledTimes(1)
  })
  it('stops complete-but-still-playing cached audio when authorization fails', async () => {
    const f = fixture(manifest(3, true)); const done = f.controller.start(reference, 'female', 'answer'); await flush()
    vi.mocked(f.api.authorize).mockResolvedValue(false)
    await vi.advanceTimersByTimeAsync(1000); await done
    expect(f.audios[0].paused).toBe(true); expect(f.audios[0].src).toBe(''); expect(f.revoked).toHaveLength(1)
    expect(f.api.cancel).toHaveBeenCalledWith('synthetic-job'); expect(f.controller.state.phase).toBe('failed')
    expect(f.api.audio).toHaveBeenCalledTimes(1)
  })
  it('authorizes over a minute of complete-job playback without consuming auth-me/chat polling budget', async () => {
    const f = fixture(manifest()); const jobChecks = vi.spyOn(speechApi, 'getSpeechJob').mockResolvedValue(manifest())
    const authMe = vi.spyOn(speechApi, 'currentUser')
    f.api.authorize = authorizeSpeechJob
    const done = f.controller.start(reference, 'female', 'answer'); await flush()
    await vi.advanceTimersByTimeAsync(61_000)
    expect(f.controller.state.phase).toBe('playing'); expect(jobChecks).toHaveBeenCalledTimes(61); expect(authMe).not.toHaveBeenCalled()
    f.audios[0].dispatchEvent(new Event('ended')); await done
  })
  it('fences late create responses and cancels by request ID before job ID arrives', async () => {
    const f = fixture(); let resolve!: (value: SpeechManifest) => void
    vi.mocked(f.api.create).mockImplementation(() => new Promise(done => { resolve = done }))
    const done = f.controller.start(reference, 'female', 'old-answer'); f.controller.stop()
    expect(f.api.cancelRequest).toHaveBeenCalledWith('00000000-0000-4000-8000-000000000002')
    resolve(manifest()); await done; expect(f.api.cancel).toHaveBeenCalledWith('synthetic-job')
    expect(f.audios).toHaveLength(0); expect(f.controller.state.phase).toBe('idle')
  })
  it('rejects a different voice/job and missing chunk indexes', async () => {
    const mismatch = fixture({ ...manifest(), voice: 'male' }); await mismatch.controller.start(reference, 'female', 'answer')
    expect(mismatch.controller.state.phase).toBe('failed'); expect(mismatch.audios).toHaveLength(0)
    const broken = fixture({ ...manifest(), chunks: [{ index: 2, url: 'ignored', duration_ms: 10 }] })
    await broken.controller.start(reference, 'female', 'answer'); expect(broken.controller.state.phase).toBe('failed')
  })
  it('cancels audio and pending delivery on Stop without any text generation API', async () => {
    const f = fixture(manifest(3)); const done = f.controller.start(reference, 'female', 'answer'); await flush(); f.controller.stop(); await done
    expect(f.audios[0].paused).toBe(true); expect(f.revoked).toHaveLength(1); expect(f.api.audio).toHaveBeenCalledTimes(1)
    expect(f.controller.state.phase).toBe('idle'); expect(f.api.cancel).toHaveBeenCalledTimes(1)
  })
  it('does not start an arriving chunk while the user paused preparation', async () => {
    const f = fixture(manifest(0, false)); vi.mocked(f.api.status).mockResolvedValue(manifest())
    const done = f.controller.start(reference, 'female', 'answer'); await flush(); f.controller.pause()
    await vi.advanceTimersByTimeAsync(400); expect(f.audios).toHaveLength(1); expect(f.audios[0].plays).toBe(0)
    await f.controller.resume(); await flush(); expect(f.audios[0].plays).toBe(1)
    f.audios[0].dispatchEvent(new Event('ended')); await done
  })
  it('pauses the old element again if its pending play promise resolves after Stop', async () => {
    let allow!: () => void
    const f = fixture(manifest(), audio => {
      audio.play = () => new Promise<void>(resolve => { allow = () => { audio.paused = false; resolve() } })
    })
    const done = f.controller.start(reference, 'female', 'old-answer'); await flush(); f.controller.stop(); allow(); await done
    expect(f.audios[0].paused).toBe(true); expect(f.audios[0].src).toBe(''); expect(f.controller.state.phase).toBe('idle')
  })
  it('retains a newer Pause when initial play resolves after the pause', async () => {
    let allow!: () => void
    const f = fixture(manifest(), audio => {
      audio.play = () => { audio.plays += 1; return new Promise<void>(resolve => { allow = () => { audio.paused = false; resolve() } }) }
    })
    const done = f.controller.start(reference, 'female', 'answer'); await flush()
    expect(f.audios[0].plays).toBe(1); f.controller.pause(); allow(); await flush()
    expect(f.audios[0].paused).toBe(true); expect(f.controller.state.phase).toBe('paused')
    expect(f.api.cancel).not.toHaveBeenCalled(); expect(f.audios[0].src).toBe('blob:private-0')
    const resumed = f.controller.resume(); allow(); await resumed
    expect(f.audios[0].paused).toBe(false); expect(f.controller.state.phase).toBe('playing')
    f.audios[0].dispatchEvent(new Event('ended')); await done
    expect(f.controller.state.phase).toBe('ready'); expect(f.api.create).toHaveBeenCalledTimes(1)
  })
  it('retains a newer Pause when a requested resume resolves late', async () => {
    const f = fixture(); const done = f.controller.start(reference, 'female', 'answer'); await flush()
    f.controller.pause(); let allow!: () => void
    f.audios[0].play = () => { f.audios[0].plays += 1; return new Promise<void>(resolve => { allow = () => { f.audios[0].paused = false; resolve() } }) }
    const pending = f.controller.resume(); f.controller.pause(); allow(); await pending
    expect(f.audios[0].paused).toBe(true); expect(f.controller.state.phase).toBe('paused')
    expect(f.api.cancel).not.toHaveBeenCalled(); expect(f.audios[0].src).toBe('blob:private-0')
    const resumed = f.controller.resume(); allow(); await resumed
    expect(f.audios[0].paused).toBe(false); expect(f.controller.state.phase).toBe('playing')
    f.audios[0].dispatchEvent(new Event('ended')); await done
    expect(f.controller.state.phase).toBe('ready'); expect(f.api.create).toHaveBeenCalledTimes(1)
  })
  it('switches voices by stopping the previous element before starting another', async () => {
    const f = fixture()
    vi.mocked(f.api.create).mockImplementation(async (_reference, voice) => ({ ...manifest(), job_id: 'job-' + voice, voice }))
    vi.mocked(f.api.status).mockImplementation(async id => ({ ...manifest(), job_id: id, voice: id === 'job-male' ? 'male' : 'female' }))
    const old = f.controller.start(reference, 'female', 'old-answer'); await flush()
    const current = f.controller.start(reference, 'male', 'new-answer'); await flush(); await old
    expect(f.audios[0].paused).toBe(true); expect(f.audios[0].src).toBe(''); expect(f.audios).toHaveLength(2)
    expect(f.controller.state.voice).toBe('male'); expect(f.controller.state.messageKey).toBe('new-answer')
    f.audios[1].dispatchEvent(new Event('ended')); await current
    expect(f.controller.state.phase).toBe('ready'); expect(f.api.cancel).toHaveBeenCalledWith('job-female')
  })
  it('keeps text-independent failure retry separate from generation', async () => {
    const f = fixture(); vi.mocked(f.api.create).mockRejectedValueOnce(new Error('Speech worker unavailable'))
    await f.controller.start(reference, 'female', 'answer'); expect(f.controller.state.phase).toBe('failed')
    const next = f.controller.start(reference, 'female', 'answer'); await flush(); f.audios[0].dispatchEvent(new Event('ended')); await next
    expect(f.controller.state.phase).toBe('ready'); expect(f.api.create).toHaveBeenCalledTimes(2)
    expect(vi.mocked(f.api.create).mock.calls.every(call => !('text' in call[0]))).toBe(true)
  })
})

describe('owner-scoped non-content speech preferences', () => {
  it('does not inherit another account settings and clears settings on account reset', () => {
    const values = new Map<string, string>([['other-application', 'preserve']])
    vi.stubGlobal('sessionStorage', { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key), key: (index: number) => [...values.keys()][index] ?? null, get length() { return values.size } })
    writeSpeechPreferences('owner-a', { enabled: true, voice: 'male' })
    expect(readSpeechPreferences('owner-a')).toEqual({ enabled: true, voice: 'male' }); expect(readSpeechPreferences('owner-b')).toEqual({ enabled: false, voice: 'female' })
    expect([...values.values()].join(' ')).not.toContain('answer')
    clearSpeechPreferences(); expect(readSpeechPreferences('owner-a').enabled).toBe(false); expect(values.get('other-application')).toBe('preserve')
  })
})
