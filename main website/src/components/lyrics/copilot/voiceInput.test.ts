import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VoiceInputController, appendVoiceTranscript, voiceFilename, type VoiceAvailability, type VoiceEnvironment, type VoiceRecorder, type VoiceSnapshot } from './voiceInput'

function deferred<T>() { let resolve!: (value: T) => void; let reject!: (error: unknown) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
const flush = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() }
function fixture(overrides: Partial<VoiceEnvironment> = {}) {
  let draft = 'Typed original'
  const tracks = [{ stop: vi.fn() }]
  const stream = { getTracks: () => tracks }
  const recorder: VoiceRecorder = {
    state: 'inactive', mimeType: 'audio/webm;codecs=opus', ondataavailable: null, onstop: null, onerror: null,
    start: vi.fn(() => { recorder.state = 'recording' }),
    stop: vi.fn(() => { recorder.state = 'inactive'; recorder.ondataavailable?.({ data: new Blob(['synthetic']) }); recorder.onstop?.() }),
  }
  const availability = vi.fn<() => Promise<VoiceAvailability>>(async () => ({ available: true, max_recording_seconds: 45, max_upload_bytes: 4 * 1024 * 1024 }))
  const transcribe = vi.fn(async (_blob: Blob, _signal: AbortSignal) => ({ text: 'recognized words', requires_review: true }))
  const states: VoiceSnapshot[] = []
  const environment: VoiceEnvironment = { secure: true, supported: true, acquire: vi.fn(async () => stream),
    recorder: vi.fn(() => recorder), setTimer: (f, n) => setTimeout(f, n), clearTimer: t => clearTimeout(t as ReturnType<typeof setTimeout>), ...overrides }
  const voice = new VoiceInputController({ availability, transcribe, getDraft: () => draft,
    setDraft: value => { draft = value }, onState: value => states.push(value) }, environment)
  return { voice, recorder, stream, tracks, availability, transcribe, environment, states,
    get draft() { return draft }, edit(value: string) { draft = value } }
}

describe('local voice capture', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('honors recorder exclusion before requesting microphone permission', async () => {
    const f = fixture()
    f.availability.mockResolvedValue({ available: true, recording_available: false, max_recording_seconds: 45, max_upload_bytes: 4 * 1024 * 1024 })
    await f.voice.start()
    expect(f.environment.acquire).not.toHaveBeenCalled()
    expect(f.environment.recorder).not.toHaveBeenCalled()
    expect(f.transcribe).not.toHaveBeenCalled()
    expect(f.draft).toBe('Typed original')
    expect(f.voice.snapshot.phase).toBe('failed')
    expect(f.voice.snapshot.message).toContain('not included in this release')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('retains existing-file transcription while microphone capture is excluded', async () => {
    const f = fixture()
    f.availability.mockResolvedValue({ available: true, recording_available: false, max_recording_seconds: 45, max_upload_bytes: 4 * 1024 * 1024 })
    await f.voice.transcribeRecording(new Blob(['synthetic audio'], { type: 'audio/webm' }))
    expect(f.environment.acquire).not.toHaveBeenCalled()
    expect(f.transcribe).toHaveBeenCalledOnce()
    expect(f.draft).toBe('Typed original recognized words')
    expect(f.voice.snapshot.phase).toBe('stopped')
  })

  it('starts only on request, releases mic before transcription, preserves later edits, and never sends chat', async () => {
    const f = fixture(); expect(f.environment.acquire).not.toHaveBeenCalled(); expect(f.states).toEqual([])
    await f.voice.start(); expect(f.voice.snapshot.phase).toBe('listening')
    f.edit('User edited the draft while recording'); f.voice.finish()
    expect(f.tracks[0].stop).toHaveBeenCalledOnce(); expect(f.voice.snapshot.phase).toBe('transcribing')
    await flush(); expect(f.draft).toBe('User edited the draft while recording recognized words')
    expect(f.voice.snapshot.phase).toBe('stopped'); expect(f.transcribe).toHaveBeenCalledOnce()
    expect(f.states.map(v => v.phase)).toEqual(['permission', 'listening', 'transcribing', 'stopped'])
  })

  it('retains typing done while the local job is pending', async () => {
    const f = fixture(), pending = deferred<{ text: string; requires_review: boolean }>(); f.transcribe.mockReturnValue(pending.promise)
    await f.voice.start(); f.voice.finish(); f.edit('Changed during transcription'); pending.resolve({ text: 'new speech', requires_review: true }); await flush()
    expect(f.draft).toBe('Changed during transcription new speech')
  })

  it('network/service failures keep the draft and close the microphone', async () => {
    const f = fixture(); f.transcribe.mockRejectedValue(new TypeError('Failed to fetch'))
    await f.voice.start(); f.voice.finish(); await flush()
    expect(f.voice.snapshot.phase).toBe('failed'); expect(f.voice.snapshot.message).toContain('local transcription')
    expect(f.draft).toBe('Typed original'); expect(f.tracks[0].stop).toHaveBeenCalledOnce()
  })

  it.each(['NotAllowedError', 'NotFoundError', 'NotReadableError'])('reports microphone %s accurately without changing text', async name => {
    const f = fixture({ acquire: vi.fn(async () => { throw new DOMException('synthetic', name) }) })
    await f.voice.start(); expect(f.voice.snapshot.phase).toBe('failed'); expect(f.draft).toBe('Typed original'); expect(f.transcribe).not.toHaveBeenCalled()
    expect(f.voice.snapshot.message).toContain(name === 'NotAllowedError' ? 'permission' : name === 'NotFoundError' ? 'No microphone' : 'busy')
  })

  it.each([{ supported: false }, { secure: false }])('rejects unsupported or insecure recording before microphone access: %j', async environment => {
    const f = fixture(environment); await f.voice.start(); expect(f.voice.snapshot.phase).toBe('failed')
    expect(f.environment.acquire).not.toHaveBeenCalled(); expect(f.availability).not.toHaveBeenCalled()
  })

  it('does not ask microphone consent when local speech is unavailable', async () => {
    const f = fixture(); f.availability.mockResolvedValue({ available: false, max_recording_seconds: 45, max_upload_bytes: 1024 })
    await f.voice.start(); expect(f.voice.snapshot.phase).toBe('failed'); expect(f.environment.acquire).not.toHaveBeenCalled()
  })

  it('bounds pending permissions and releases a stream that arrives after cancellation', async () => {
    const pending = deferred<{ getTracks(): { stop(): void }[] }>(); const f = fixture({ acquire: vi.fn(() => pending.promise) })
    const start = f.voice.start(); await flush(); vi.advanceTimersByTime(15001)
    expect(f.voice.snapshot.phase).toBe('failed'); pending.resolve(f.stream); await start
    expect(f.tracks[0].stop).toHaveBeenCalledOnce(); expect(f.environment.recorder).not.toHaveBeenCalled(); expect(f.draft).toBe('Typed original')
  })

  it('does not overlap microphone permission requests', async () => {
    const pending = deferred<{ getTracks(): { stop(): void }[] }>(); const f = fixture({ acquire: vi.fn(() => pending.promise) })
    const start = f.voice.start(); await flush(); await f.voice.start()
    expect(f.environment.acquire).toHaveBeenCalledOnce(); pending.resolve(f.stream); await start; f.voice.cancel()
  })

  it('cancellation aborts transcription and ignores an obsolete final callback', async () => {
    const f = fixture(), pending = deferred<{ text: string; requires_review: boolean }>(); f.transcribe.mockReturnValue(pending.promise)
    await f.voice.start(); f.voice.finish(); const signal = f.transcribe.mock.calls[0][1]; f.voice.cancel(); f.edit('User replacement')
    pending.resolve({ text: 'obsolete final', requires_review: true }); await flush()
    expect(signal.aborted).toBe(true); expect(f.draft).toBe('User replacement'); expect(f.voice.snapshot.phase).toBe('stopped')
  })

  it('a duplicate final/stop event cannot append speech twice', async () => {
    const f = fixture(); await f.voice.start(); const lateStop = f.recorder.onstop!
    f.voice.finish(); lateStop(); await flush(); lateStop(); await flush()
    expect(f.transcribe).toHaveBeenCalledOnce(); expect(f.draft).toBe('Typed original recognized words')
  })

  it('a stale recorder callback after cancel cannot mutate the next capture', async () => {
    const f = fixture(); await f.voice.start(); const oldData = f.recorder.ondataavailable!; const oldStop = f.recorder.onstop!
    f.voice.cancel(); await f.voice.start(); oldData({ data: new Blob(['stale']) }); oldStop()
    expect(f.voice.snapshot.phase).toBe('listening'); expect(f.transcribe).not.toHaveBeenCalled(); f.voice.cancel()
  })

  it('stops at the duration limit and adds the result only for review', async () => {
    const f = fixture(); await f.voice.start(); vi.advanceTimersByTime(45000); await flush()
    expect(f.recorder.stop).toHaveBeenCalledOnce(); expect(f.draft).toBe('Typed original recognized words'); expect(f.voice.snapshot.message).toContain('Review')
  })

  it('bounds recording bytes without sending an oversized blob', async () => {
    const f = fixture(); f.availability.mockResolvedValue({ available: true, max_recording_seconds: 45, max_upload_bytes: 8 })
    await f.voice.start(); f.recorder.ondataavailable!({ data: new Blob(['012345678']) })
    expect(f.voice.snapshot.phase).toBe('failed'); expect(f.transcribe).not.toHaveBeenCalled(); expect(f.tracks[0].stop).toHaveBeenCalledOnce()
  })

  it('bounds transcription time and ignores a result after the deadline', async () => {
    const f = fixture(), pending = deferred<{ text: string; requires_review: boolean }>(); f.transcribe.mockReturnValue(pending.promise)
    await f.voice.start(); f.voice.finish(); const signal = f.transcribe.mock.calls[0][1]; vi.advanceTimersByTime(50001)
    pending.resolve({ text: 'too late', requires_review: true }); await flush()
    expect(signal.aborted).toBe(true); expect(f.voice.snapshot.phase).toBe('failed'); expect(f.voice.snapshot.message).toContain('timed out'); expect(f.draft).toBe('Typed original')
  })

  it.each([{ text: '', requires_review: true }, { text: 'x'.repeat(4001), requires_review: true }, { text: 'unexpected', requires_review: false }])('rejects empty, oversized, or unreviewable result', async result => {
    const f = fixture(); f.transcribe.mockResolvedValue(result); await f.voice.start(); f.voice.finish(); await flush()
    expect(f.voice.snapshot.phase).toBe('failed'); expect(f.draft).toBe('Typed original')
  })

  it('dispose releases recording resources and makes callbacks obsolete', async () => {
    const f = fixture(); await f.voice.start(); const callback = f.recorder.onstop!; const count = f.states.length
    f.voice.dispose(); callback(); await flush(); await f.voice.start()
    expect(f.tracks[0].stop).toHaveBeenCalledOnce(); expect(f.transcribe).not.toHaveBeenCalled(); expect(f.states.length).toBe(count)
  })

  it('preserves composer whitespace and matches recorder filename formats', () => {
    expect(appendVoiceTranscript('Keep my edits\n', ' new words ')).toBe('Keep my edits\nnew words')
    expect(appendVoiceTranscript('existing', '')).toBe('existing')
    expect(voiceFilename(new Blob([], { type: 'audio/mp4' }))).toBe('voice.m4a')
    expect(voiceFilename(new Blob([], { type: 'audio/ogg;codecs=opus' }))).toBe('voice.ogg')
  })

  it('imports prerecorded speech when microphone recording is unsupported and preserves edits', async () => {
    const f = fixture({ supported: false }), pending = deferred<{ text: string; requires_review: boolean }>(); f.transcribe.mockReturnValue(pending.promise)
    const job = f.voice.transcribeRecording(new Blob(['synthetic recording'], { type: 'audio/mp4' })); await flush()
    expect(f.voice.snapshot.phase).toBe('transcribing'); expect(f.environment.acquire).not.toHaveBeenCalled()
    f.edit('Edited while importing'); pending.resolve({ text: 'recognized import', requires_review: true }); await job
    expect(f.draft).toBe('Edited while importing recognized import')
  })

  it('rejects overlapping imports and ignores a cancelled import result', async () => {
    const f = fixture(), pending = deferred<{ text: string; requires_review: boolean }>(); f.transcribe.mockReturnValue(pending.promise)
    const job = f.voice.transcribeRecording(new Blob(['synthetic'], { type: 'audio/wav' })); await flush()
    await f.voice.transcribeRecording(new Blob(['duplicate'], { type: 'audio/wav' })); await f.voice.start()
    expect(f.transcribe).toHaveBeenCalledOnce(); expect(f.environment.acquire).not.toHaveBeenCalled()
    f.voice.cancel(); pending.resolve({ text: 'obsolete import', requires_review: true }); await job
    expect(f.draft).toBe('Typed original')
  })

  it('rejects an oversized or unsupported imported recording before transcription', async () => {
    const f = fixture(); f.availability.mockResolvedValue({ available: true, max_recording_seconds: 45, max_upload_bytes: 4 })
    await f.voice.transcribeRecording(new Blob(['too large'], { type: 'audio/wav' })); expect(f.voice.snapshot.phase).toBe('failed')
    await f.voice.transcribeRecording(new Blob(['x'], { type: 'application/octet-stream' })); expect(f.voice.snapshot.phase).toBe('failed')
    expect(f.transcribe).not.toHaveBeenCalled(); expect(f.draft).toBe('Typed original')
  })
})
