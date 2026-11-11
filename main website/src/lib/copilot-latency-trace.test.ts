import { afterEach, describe, expect, it, vi } from 'vitest'
import * as standalone from '../../../frontend/src/latencyTrace'
import * as legacy from '../../integrations/dj-bot/src/latencyTrace'
import * as embedded from '../components/lyrics/copilot/latencyTrace'

const id = 'f76d26e8-9d96-491d-a046-b1636c064609'
const requestId = '0123456789abcdef0123456789abcdef'
const modules = { standalone, legacy, embedded }

function harness(module: (typeof modules)[keyof typeof modules]) {
  let clock = 100, visible = true, sequence = 0
  const frames = new Map<number, () => void>()
  let listener: (() => void) | undefined
  let longTask: ((start: number, duration: number) => void) | null = null
  const publish = vi.fn()
  const environment = {
    now: () => clock,
    frame: (callback: () => void) => { frames.set(++sequence, callback); return sequence },
    cancel: (frame: number) => { frames.delete(frame) },
    visible: () => visible,
    listen: (callback: () => void) => { listener = callback; return () => { listener = undefined } },
    longTasks: (callback: (start: number, duration: number) => void) => {
      longTask = callback; return () => { longTask = null }
    },
  }
  const trace = new module.TurnLatencyTrace(id, 'website-embedded', clock, publish, environment)
  const paint = (at: number) => {
    clock = at
    for (let n = 0; n < 2; n++) {
      const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(callback => callback())
    }
  }
  return { trace, paint, publish, element: {} as HTMLElement,
    advance: (at: number) => { clock = at },
    longTask: (start: number, duration: number) => longTask?.(start, duration),
    observingLongTasks: () => longTask !== null,
    show: () => { visible = true; listener?.() }, hide: () => { visible = false } }
}

afterEach(() => {
  Object.values(modules).forEach(module => module.clearLatencyTraces())
  vi.unstubAllGlobals()
})

for (const [name, module] of Object.entries(modules)) describe(`${name} content-free latency`, () => {
  it('uses original input creation time and records handler dispatch delay separately', () => {
    const submission = module.latencySubmissionTime(125.5, 'send-click', 1000, 1_000_000_000)
    expect(submission).toEqual({ at: 125.5, handlerAt: 1000, source: 'send-click', clock: 'event-monotonic' })
    const trace = new module.TurnLatencyTrace(id, 'website-embedded', submission.at, vi.fn())
    trace.inputTiming(submission)
    expect(trace.snapshot.input_source).toBe('send-click')
    expect(trace.snapshot.input_clock).toBe('event-monotonic')
    expect(trace.snapshot.input_handler_delay_ms).toBe(874.5)
  })

  it('normalizes legacy epoch event clocks to performance.timeOrigin', () => {
    expect(module.latencySubmissionTime(1_000_000_125.5, 'enter-key', 1000, 1_000_000_000))
      .toEqual({ at: 125.5, handlerAt: 1000, source: 'enter-key', clock: 'event-epoch' })
  })

  it.each([undefined, 0, -1, NaN, Infinity, 1001])('labels invalid or future event timestamp %s as handler fallback', timestamp => {
    expect(module.latencySubmissionTime(timestamp, 'form-submit', 1000, 1_000_000_000))
      .toEqual({ at: 1000, handlerAt: 1000, source: 'form-submit', clock: 'handler-entry' })
  })

  it('requires a valid time origin before converting epoch timestamps', () => {
    expect(module.latencySubmissionTime(1_000_000_125, 'retry-click', 1000, NaN).clock).toBe('handler-entry')
    expect(module.latencySubmissionTime(1_000_000_125, 'retry-click', 1000, 0).clock).toBe('handler-entry')
  })

  it('retains prior instruction timing with explicit inherited provenance', () => {
    expect(module.latencySubmissionTime(125, 'steering-instruction', 1000, 1_000_000_000))
      .toEqual({ at: 125, handlerAt: 1000, source: 'steering-instruction', clock: 'inherited-instruction' })
    expect(module.latencySubmissionTime(1_000_000_125, 'steering-instruction', 1000, 1_000_000_000).clock)
      .toBe('handler-entry')
  })

  it('rejects mismatched origins, nonfinite timing and unrecognized provenance', () => {
    const { trace } = harness(module)
    trace.inputTiming({ at: 90, handlerAt: 100, source: 'send-click', clock: 'event-monotonic' })
    trace.inputTiming({ at: 100, handlerAt: Infinity, source: 'send-click', clock: 'event-monotonic' })
    trace.inputTiming({ at: 100, handlerAt: 99, source: 'send-click', clock: 'event-monotonic' })
    trace.inputTiming({ at: 100, handlerAt: 120, source: 'private prompt' as embedded.LatencyInputSource, clock: 'event-monotonic' })
    expect(trace.snapshot.input_source).toBeUndefined()
    expect(trace.snapshot.input_handler_delay_ms).toBeUndefined()
    expect(module.latencySubmissionTime(100, 'private prompt' as embedded.LatencyInputSource, 120, 1_000_000_000).source)
      .toBe('handler-entry')
    expect(JSON.stringify(trace.snapshot)).not.toContain('private prompt')
  })

  it('requires an accepted matching revision before certifying a provisional paint', () => {
    const { trace, paint, element } = harness(module)
    trace.observe(element, 0, false); paint(600)
    expect(trace.snapshot.candidate_visible_ms).toEqual({ '0': 500 })
    expect(trace.snapshot.first_accepted_answer_text_visible_ms).toBeUndefined()
    trace.accept(0, { quality: 'accepted', retries: 0 }, true)
    expect(trace.snapshot.first_accepted_answer_text_visible_ms).toBe(500)
    expect(trace.snapshot.accepted_reply_visible_ms).toBeUndefined()
    trace.observe(element, 0, true); paint(900)
    expect(trace.snapshot.accepted_reply_visible_ms).toBe(800)
    expect(trace.snapshot.first_accepted_answer_text_visible_ms).toBe(500)
  })

  it('uses final corrected paint when earlier text differs from the accepted answer', () => {
    const { trace, paint, element } = harness(module)
    trace.observe(element, 0, false); paint(400)
    trace.accept(0, { quality: 'corrected', retries: 1, buffered: true }, false)
    expect(trace.snapshot.first_accepted_answer_text_visible_ms).toBeUndefined()
    trace.observe(element, 0, true); paint(800)
    expect(trace.snapshot.first_accepted_answer_text_visible_ms).toBe(700)
  })

  it('does not reuse a rejected older revision after steering', () => {
    const { trace, paint, element } = harness(module)
    trace.observe(element, 0, false); paint(300)
    trace.instruction(1, 350); trace.revision(1)
    trace.accept(1, { quality: 'accepted' }, true)
    expect(trace.snapshot.first_accepted_answer_text_visible_ms).toBeUndefined()
    trace.observe(element, 1, true); paint(850)
    expect(trace.snapshot.first_accepted_answer_text_visible_ms).toBe(750)
    expect(trace.snapshot.latest_instruction_to_first_accepted_text_ms).toBe(500)
  })

  it.each(['failed', 'cancelled'] as const)('never accepts a late response following %s', outcome => {
    const { trace, paint, element } = harness(module)
    trace.observe(element, 0, false); paint(300)
    trace.end(outcome); trace.accept(0, { quality: 'accepted' }, true)
    trace.observe(element, 0, true); paint(500)
    expect(trace.snapshot.outcome).toBe(outcome)
    expect(trace.snapshot.accepted_revision).toBeUndefined()
    expect(trace.snapshot.first_accepted_answer_text_visible_ms).toBeUndefined()
  })

  it('waits for a visible paint opportunity and cancels pending frames on dispose', () => {
    const { trace, paint, hide, show, element, publish } = harness(module)
    hide(); trace.accept(0, { quality: 'accepted' }, false)
    trace.observe(element, 0, true); paint(300)
    expect(trace.snapshot.accepted_reply_visible_ms).toBeUndefined()
    show(); paint(700)
    expect(trace.snapshot.accepted_reply_visible_ms).toBe(600)
    const published = publish.mock.calls.length
    trace.dispose(); trace.mark('chat_stream_closed'); paint(900)
    expect(publish).toHaveBeenCalledTimes(published)
  })

  it('allows only bounded numeric proxy/backend stages and safe correlation IDs', () => {
    const { trace } = harness(module)
    trace.requestId('private-account-name')
    expect(trace.snapshot.http_request_id).toBeUndefined()
    trace.requestId(requestId)
    trace.serverTiming('proxy_auth;dur=1.2345, upstream_headers;dur=20, proxy_body;dur=-1, proxy_authorization;dur=Infinity, proxy_headers_total;dur=3600001, password;dur=3, proxy_body;desc="private", proxy_auth;dur=999')
    trace.accept(0, { requestId: 'secret-token', quality: 'private prompt', retries: 4,
      performance: { generation_ms: 8, prompt: 4, 'private text_ms': 5, bad_ms: Infinity, huge_ms: 3_600_001 } }, false)
    expect(trace.snapshot.proxy_ms).toEqual({ proxy_auth: 1.235, upstream_headers: 20 })
    expect(trace.snapshot.backend_ms).toEqual({ generation_ms: 8 })
    expect(trace.snapshot.http_request_id).toBe(requestId)
    expect(trace.snapshot.accepted_request_id).toBeUndefined()
    expect(trace.snapshot.quality_status).toBeUndefined()
    expect(trace.snapshot.retry_count).toBeUndefined()
    expect(JSON.stringify(trace.snapshot)).not.toMatch(/secret|password|private prompt|private text/)
    trace.serverTiming('x'.repeat(4097))
    expect(trace.snapshot.proxy_ms).toEqual({ proxy_auth: 1.235, upstream_headers: 20 })
  })

  it('bounds stages/instructions and ignores text or unknown stages', () => {
    const { trace } = harness(module)
    trace.stage('private user prompt')
    for (let i = 0; i < 100; i++) { trace.stage('generating'); trace.instruction(i, 100 + i) }
    trace.revision(100)
    expect(trace.snapshot.stages).toHaveLength(64)
    expect(trace.snapshot.instructions).toHaveLength(16)
    expect(trace.snapshot.revision).toBe(0)
    expect(JSON.stringify(trace.snapshot)).not.toContain('private user prompt')
  })

  it('retains only registered bounded numeric backend content metrics', () => {
    const { trace } = harness(module)
    trace.accept(0, { performance: { provider_raw_chunk_count: 7, provider_raw_chars: 44,
      provider_raw_gap_p95_exact: 1, provider_raw_gap_max_ms: 150.25,
      correction_provider_visible_chunk_count: 3, output_truncated: 0, path_model_buffered: 1,
      buffered_constraints: 1, provider_terminal_confirmation_ms: 8.25,
      provider_control_confirmation_required: 1, provider_control_confirmation_attempted: 1, provider_control_confirmed: 0,
      provider_raw_prompt: 1, secret_count: 1, provider_visible_chars: Infinity, provider_terminal_observed: 2,
      provider_visible_chunk_count: 1.5 } }, false)
    expect(trace.snapshot.backend_metrics).toEqual({ provider_raw_chunk_count: 7, provider_raw_chars: 44,
      provider_raw_gap_p95_exact: 1, provider_raw_gap_max_ms: 150.25,
      correction_provider_visible_chunk_count: 3, output_truncated: 0, path_model_buffered: 1,
      buffered_constraints: 1, provider_terminal_confirmation_ms: 8.25,
      provider_control_confirmation_required: 1, provider_control_confirmation_attempted: 1, provider_control_confirmed: 0 })
    expect(JSON.stringify(trace.snapshot.backend_metrics)).not.toMatch(/secret|prompt/)
  })

  it('records continuation waiting and keeps its attempt evidence separate from initial and correction work', () => {
    const { trace, advance } = harness(module)
    advance(200); trace.stage('generating')
    advance(500); trace.stage('continuing')
    advance(800); trace.stage('correcting')
    trace.accept(0, { performance: {
      provider_raw_chunk_count: 12, initial_output_truncated: 1,
      continuation_count: 1, continuation_ms: 300,
      continuation_provider_raw_chunk_count: 8,
      continuation_provider_visible_gap_max_ms: 54.25,
      continuation_provider_terminal_confirmed: 1,
      continuation_provider_control_confirmed: 1,
      continuation_provider_control_completed: 1,
      continuation_provider_control_stopped: 0,
      continuation_provider_control_failed: 0,
      continuation_provider_bounded_context_checked: 1,
      continuation_provider_bounded_prompt_tokens: 3596,
      continuation_output_truncated: 0,
      correction_provider_raw_chunk_count: 6,
      correction_provider_bounded_context_checked: 1,
      correction_provider_bounded_prompt_tokens: 3500,
      buffered_production: 1, output_truncated: 0,
    } }, false)
    expect(trace.snapshot.stages).toEqual([
      { stage: 'generating', at_ms: 100 }, { stage: 'continuing', at_ms: 400 },
      { stage: 'correcting', at_ms: 700 },
    ])
    expect(trace.snapshot.backend_ms).toEqual({ continuation_ms: 300,
      continuation_provider_visible_gap_max_ms: 54.25 })
    expect(trace.snapshot.backend_metrics).toMatchObject({
      provider_raw_chunk_count: 12, initial_output_truncated: 1, continuation_count: 1,
      continuation_provider_raw_chunk_count: 8, continuation_provider_visible_gap_max_ms: 54.25,
      continuation_provider_terminal_confirmed: 1, continuation_provider_control_confirmed: 1,
      continuation_provider_control_completed: 1, continuation_provider_control_stopped: 0,
      continuation_provider_control_failed: 0,
      continuation_provider_bounded_context_checked: 1, continuation_provider_bounded_prompt_tokens: 3596,
      continuation_output_truncated: 0, correction_provider_raw_chunk_count: 6,
      correction_provider_bounded_context_checked: 1, correction_provider_bounded_prompt_tokens: 3500,
      buffered_production: 1, output_truncated: 0,
    })
  })

  it('rejects invalid continuation flags, unknown names and private payloads without interrupting acceptance', () => {
    const { trace } = harness(module)
    trace.stage('continuing private instructions')
    trace.accept(0, { performance: {
      continuation_count: 2, initial_output_truncated: -1,
      continuation_provider_terminal_confirmed: 2,
      continuation_provider_control_confirmed: 0.5,
      continuation_provider_control_completed: 2,
      continuation_provider_control_stopped: 0.5,
      continuation_provider_control_failed: -1,
      continuation_provider_bounded_context_checked: 2,
      continuation_provider_bounded_prompt_tokens: 2.5,
      continuation_provider_raw_chars: Infinity,
      continuation_provider_raw_gap_max_ms: 3_600_001,
      continuation_provider_raw_gap_p95_exact: 2,
      continuation_provider_raw_prompt: 123,
      continuation_correction_provider_raw_chars: 5,
      buffered_production: 2, continuation_provider_visible_chunk_count: 4,
      private_payload: 'private request material' as unknown as number,
    } }, false)
    expect(trace.snapshot.outcome).toBe('accepted')
    expect(trace.snapshot.stages).toEqual([])
    expect(trace.snapshot.backend_metrics).toEqual({ continuation_provider_visible_chunk_count: 4 })
    expect(JSON.stringify(trace.snapshot)).not.toMatch(/private request|private instructions|raw_prompt|private_payload/)
  })

  it('retains the full emitted initial, continuation and correction metric set within the existing bound', () => {
    const { trace } = harness(module)
    const performance: Record<string, number> = {}
    const contentFields = ['chunk_count', 'chars', 'first_content_ms', 'last_content_ms',
      'gap_count', 'gap_max_ms', 'gap_sample_count', 'gap_overflow_count', 'gap_p95_ms',
      'gap_p95_exact', 'observation_failures']
    const terminalFields = ['done_marker', 'finish_stop', 'finish_length', 'finish_other',
      'terminal_observed', 'terminal_confirmed', 'terminal_confirmation_ms',
      'control_confirmation_required', 'control_confirmation_attempted', 'control_confirmed',
      'control_completed', 'control_stopped', 'control_failed']
    // These match the actual provider attempt receipts, with bounded-context
    // counters only on the continuation and its possible corrective attempt.
    for (const prefix of ['', 'continuation_', 'correction_']) {
      for (const surface of ['provider_raw_', 'provider_visible_']) {
        for (const field of contentFields) performance[prefix + surface + field] = 1
      }
      for (const field of terminalFields) performance[prefix + 'provider_' + field] = 1
      performance[prefix + 'output_truncated'] = 0
      if (prefix) {
        performance[prefix + 'provider_bounded_context_checked'] = 1
        performance[prefix + 'provider_bounded_prompt_tokens'] = 3000
      }
    }
    for (const path of ['application', 'model_streamed', 'model_buffered']) performance['path_' + path] = 1
    for (const reason of ['constraints', 'output_kind', 'lyric_policy', 'application', 'tool', 'audio', 'production', 'web']) {
      performance['buffered_' + reason] = 1
    }
    performance.initial_output_truncated = 1; performance.continuation_count = 1
    for (const field of contentFields) performance['api_delta_dispatch_' + field] = 1
    expect(Object.keys(performance)).toHaveLength(136)
    trace.accept(0, { performance }, false)
    expect(trace.snapshot.backend_metrics).toEqual(performance)
  })

  it('keeps only registered finite millisecond observations for all attempts and API stages', () => {
    const { trace } = harness(module)
    const valid = { api_provider_prompt_count_ms: 2, api_continuation_authorization_ms: 3,
      continuation_preparation_ms: 4, continuation_ms: 300, correction_ms: 25, persistence_ms: 2,
      continuation_provider_terminal_confirmation_ms: 5, correction_provider_headers_ms: 3,
      api_delta_dispatch_gap_max_ms: 50 }
    trace.accept(0, { performance: { ...valid, private_user_material_ms: 4,
      api_private_prompt_ms: 1, continuation_private_prompt_ms: 4,
      continuation_correction_provider_headers_ms: 2, provider_stream_ms: Infinity,
      api_provider_drain_ms: -1, initial_generation_ms: 3_600_001 } }, false)
    expect(trace.snapshot.backend_ms).toEqual(valid)
    expect(Object.keys(trace.snapshot.backend_ms!)).toHaveLength(9)
    expect(JSON.stringify(trace.snapshot)).not.toMatch(/private_user|private_prompt/)
  })

  it('bounds overflowing content metrics without accepting unknown or private-key fields', () => {
    const { trace } = harness(module)
    const performance: Record<string, number> = {}
    for (let n = 0; n < 200; n++) performance[`private_payload_${n}`] = 1
    const fields = ['chunk_count', 'chars', 'first_content_ms', 'last_content_ms',
      'gap_count', 'gap_max_ms', 'gap_sample_count', 'gap_overflow_count', 'gap_p95_ms',
      'gap_p95_exact', 'observation_failures']
    const terminal = ['done_marker', 'finish_stop', 'finish_length', 'finish_other',
      'terminal_observed', 'terminal_confirmed', 'terminal_confirmation_ms',
      'control_confirmation_required', 'control_confirmation_attempted', 'control_confirmed',
      'control_completed', 'control_stopped', 'control_failed', 'bounded_context_checked', 'bounded_prompt_tokens']
    // Include hypothetical registered prefix/surface combinations beyond the
    // actual136-field receipt to exercise the fixed160-field defensive cap.
    for (const prefix of ['', 'continuation_', 'correction_']) {
      for (const surface of ['provider_raw_', 'provider_visible_', 'api_delta_dispatch_']) {
        for (const field of fields) performance[prefix + surface + field] = 1
      }
      for (const field of terminal) performance[prefix + 'provider_' + field] = 1
      performance[prefix + 'output_truncated'] = 0
      for (const path of ['application', 'model_streamed', 'model_buffered']) performance[prefix + 'path_' + path] = 1
      for (const reason of ['constraints', 'output_kind', 'lyric_policy', 'application', 'tool', 'audio', 'production', 'web']) {
        performance[prefix + 'buffered_' + reason] = 1
      }
    }
    trace.accept(0, { performance }, false)
    expect(trace.snapshot.outcome).toBe('accepted')
    expect(Object.keys(trace.snapshot.backend_metrics!)).toHaveLength(160)
    expect(Object.keys(trace.snapshot.backend_ms!).length).toBeLessThanOrEqual(128)
    expect(JSON.stringify(trace.snapshot)).not.toContain('private_payload')
  })

  it('keeps incomplete-error retry evidence as numbers without retaining error content', () => {
    const { trace } = harness(module)
    trace.recordStreamError({ retry_count: 1, rule_ids: ['incomplete_output', 'private-user-content'] })
    trace.end('failed')
    expect(trace.snapshot).toMatchObject({ stream_error: 1, incomplete_output: 1, retry_count: 1, outcome: 'failed' })
    expect(JSON.stringify(trace.snapshot)).not.toMatch(/private-user-content|rule_ids/)
  })

  it('keeps parsed and visible-growth paint gaps separate without publishing every delta', () => {
    const { trace, paint, element, advance, publish } = harness(module)
    advance(200); trace.receivedChunk(30); trace.parsedDelta(3, 0)
    Object.assign(element, { textContent: 'abc' }); trace.observe(element, 0, false); paint(300)
    const published = publish.mock.calls.length
    advance(350); trace.receivedChunk(20); trace.parsedDelta(2, 0)
    Object.assign(element, { textContent: 'abcde' }); trace.observe(element, 0, false); paint(600)
    expect(publish).toHaveBeenCalledTimes(published)
    expect(trace.snapshot.browser_transport).toMatchObject({ count: 2, units: 50, max_gap_ms: 150 })
    expect(trace.snapshot.content?.['0']).toMatchObject({
      parsed_delta: { count: 2, units: 5, first_ms: 100, last_ms: 250, max_gap_ms: 150, p95_gap_ms: 150 },
      paint_opportunity: { count: 2, units: 5, first_ms: 200, last_ms: 500, max_gap_ms: 300, p95_gap_ms: 300 },
    })
    expect(trace.snapshot.first_accepted_answer_text_visible_ms).toBeUndefined()
    trace.end('failed')
    advance(1000); trace.parsedDelta(10, 0); trace.receivedChunk(50)
    expect(trace.snapshot.content?.['0'].parsed_delta.count).toBe(2)
    expect(trace.snapshot.first_accepted_answer_text_visible_ms).toBeUndefined()
    expect(JSON.stringify(trace.snapshot)).not.toContain('abc')
  })

  it('separates revision metrics and caps their keys to the instruction bound', () => {
    const { trace, advance } = harness(module)
    advance(200); trace.parsedDelta(3, 0)
    trace.revision(1); advance(400); trace.parsedDelta(5, 1)
    trace.parsedDelta(100, -1); trace.parsedDelta(100, 17)
    expect(Object.keys(trace.snapshot.content!)).toEqual(['0', '1'])
    expect(trace.snapshot.content?.['0'].parsed_delta.units).toBe(3)
    expect(trace.snapshot.content?.['1'].parsed_delta.units).toBe(5)
  })

  it.each(['failed', 'cancelled', 'dispose'] as const)('bounds relevant long tasks and disconnects on %s', outcome => {
    const { trace, advance, longTask, observingLongTasks } = harness(module)
    advance(500); longTask(20, 50); longTask(80, 100); longTask(300, 70)
    longTask(300, Infinity); longTask(NaN, 70)
    expect(trace.snapshot.long_tasks).toEqual({ supported: true, count: 2, total_ms: 150, max_ms: 80 })
    if (outcome === 'dispose') trace.dispose(); else trace.end(outcome)
    expect(observingLongTasks()).toBe(false)
    advance(900); longTask(600, 200)
    expect(trace.snapshot.long_tasks?.count).toBe(2)
  })

  it('is disabled by default, bounded to 32 records and clears all records at an auth boundary', () => {
    const surface = Object.assign(new EventTarget(), { location: { search: '' } })
    vi.stubGlobal('window', surface)
    expect(module.startTurnLatencyTrace(id, 'standalone')).toBeNull()
    surface.location.search = '?latency_trace=1'
    let value = ''
    const container = { setAttribute: (_: string, data: string) => { value = data }, removeAttribute: () => { value = '' } } as unknown as HTMLElement
    const detach = module.attachLatencyTraceContainer(container)
    const old = module.startTurnLatencyTrace(id, 'standalone')!
    for (let i = 0; i < 40; i++) module.startTurnLatencyTrace(id, 'standalone')
    expect(JSON.parse(value)).toHaveLength(32)
    module.clearLatencyTraces()
    expect(JSON.parse(value)).toEqual([])
    old.mark('chat_first_delta')
    expect(JSON.parse(value)).toEqual([])
    detach(); expect(value).toBe('')
  })
})

it('keeps maintained timing implementations identical', async () => {
  const { readFileSync } = await import('node:fs')
  const content = (relative: string) => readFileSync(new URL(relative, import.meta.url), 'utf8')
  expect(content('../../../frontend/src/latencyTrace.ts')).toBe(content('../../integrations/dj-bot/src/latencyTrace.ts'))
  expect(content('../../../frontend/src/latencyTrace.ts')).toBe(content('../components/lyrics/copilot/latencyTrace.ts'))
})

it('collects proxy stages from the actual embedded stream and clears diagnostics with authentication', async () => {
  vi.resetModules()
  const surface = Object.assign(new EventTarget(), { location: { origin: 'http://localhost:3000', search: '?latency_trace=1' } })
  vi.stubGlobal('window', surface)
  vi.stubGlobal('document', { cookie: 'roro_csrf=synthetic-csrf' })
  const fetcher = vi.fn()
  vi.stubGlobal('fetch', fetcher)
  const api = await import('../components/lyrics/copilot/api')
  const tracing = await import('../components/lyrics/copilot/latencyTrace')
  fetcher.mockResolvedValueOnce(Response.json({ user: { id: 'private-user', username: 'Private name' }, expires_at: '2026-11-18T00:00:00Z', csrf_token: null }))
  await api.currentUser()
  const trace = tracing.startTurnLatencyTrace(id, 'website-embedded')!
  let mirror = ''
  const detach = tracing.attachLatencyTraceContainer({
    setAttribute: (_: string, value: string) => { mirror = value }, removeAttribute: () => {},
  } as unknown as HTMLElement)
  const reply = { reply: 'Synthetic verified answer', quality: { status: 'accepted' } }
  fetcher.mockResolvedValueOnce(new Response([
    { type: 'status', stage: 'generating' },
    { type: 'delta', text: reply.reply, revision: 0 },
    { type: 'done', response: reply },
  ].map(item => JSON.stringify(item)).join('\n') + '\n', { headers: {
    'content-type': 'application/x-ndjson', 'X-Roro-Request-ID': requestId,
    'Server-Timing': 'proxy_auth;dur=2.5, upstream_headers;dur=12, private_account;dur=1',
  } }))
  const delta = vi.fn()
  const result = await api.streamChat('private-session', 'dj', 'private prompt', delta,
    undefined, undefined, undefined, id, undefined, undefined, trace)
  expect(result).toEqual(reply)
  expect(delta).toHaveBeenCalledWith(reply.reply, 0)
  expect(trace.snapshot.http_request_id).toBe(requestId)
  expect(trace.snapshot.proxy_ms).toEqual({ proxy_auth: 2.5, upstream_headers: 12 })
  expect(trace.snapshot.marks_ms).toHaveProperty('chat_response_headers')
  expect(trace.snapshot.marks_ms).toHaveProperty('chat_done_event')
  expect(trace.snapshot.marks_ms).toHaveProperty('chat_stream_closed')
  expect(mirror).not.toMatch(/private-user|Private name|private-session|private prompt|Synthetic verified answer|private_account/)
  api.clearAuthentication()
  expect(JSON.parse(mirror)).toEqual([])
  detach()
})
