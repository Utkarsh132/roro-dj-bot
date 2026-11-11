import { describe, expect, it } from 'vitest'
import { ContentGaps, NdjsonContentObservation } from '../components/lyrics/copilot/streamObservations'

const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value) + '\n')
const id = '01234567-89ab-cdef-0123-456789abcdef'

describe('bounded content-free stream summaries', () => {
  it('measures content gaps on one origin and distinguishes a capped p95 from the all-event maximum', () => {
    const gaps = new ContentGaps(2)
    gaps.observe(3, 10); gaps.observe(2, 30); gaps.observe(1, 35); gaps.observe(1, 1035)
    expect(gaps.snapshot()).toEqual({ count: 4, units: 7, first_ms: 10, last_ms: 1035,
      max_gap_ms: 1000, p95_gap_ms: 20, sampled_gaps: 2, dropped_gaps: 1, p95_exact: 0, observation_failures: 0 })
    gaps.observe(1, 1034); gaps.observe(1, Infinity); gaps.observe(-1, 1036); gaps.observe(NaN, 1036)
    expect(gaps.snapshot().count).toBe(4)
    expect(JSON.stringify(gaps)).not.toMatch(/text|cookie|prompt/)
  })

  it('counts only parsed content across split UTF-8 and multiple NDJSON frames, by revision', () => {
    const observer = new NdjsonContentObservation()
    observer.receive(encode({ type: 'turn', client_turn_id: id, revision: 0 }), 5)
    observer.receive(encode({ type: 'status', stage: 'generating', private: 'private-never-retained' }), 7)
    const first = encode({ type: 'delta', text: 'Hi 🎵', revision: 0 })
    const split = first.indexOf(0xf0) + 2
    observer.receive(first.subarray(0, split), 10)
    expect(observer.snapshot().revisions).toEqual({})
    observer.receive(first.subarray(split), 20)
    observer.receive(encode({ type: 'delta', text: '!', revision: 0 }), 60)
    observer.receive(new TextEncoder().encode([
      { type: 'reset', revision: 1 }, { type: 'delta', text: 'Fresh', revision: 1 },
      { type: 'done', response: { quality: { retry_count: 1, buffered: true }, reply: 'private-never-retained' } },
    ].map(frame => JSON.stringify(frame)).join('\n') + '\n'), 90)
    observer.finish()
    const value = observer.snapshot()
    expect(value).toMatchObject({ client_turn_id: id, terminal_done: 1, terminal_error: 0, retry_count: 1, buffered: 1,
      revisions: { '0': { count: 2, units: 6, first_ms: 20, last_ms: 60, max_gap_ms: 40, p95_gap_ms: 40 },
        '1': { count: 1, units: 5, first_ms: 90, last_ms: 90 } } })
    expect(JSON.stringify(value)).not.toMatch(/private|Fresh|Hi|reply|cookie|stage/)
  })

  it('bounds oversized/incomplete diagnostics while recovering at a following frame boundary', () => {
    const observer = new NdjsonContentObservation()
    observer.receive(new TextEncoder().encode('x'.repeat(70000) + '\n' + JSON.stringify({ type: 'delta', text: 'ok', revision: 0 }) + '\n'), 10)
    observer.receive(new TextEncoder().encode('{"type":"delta","text":"cut'), 20)
    observer.finish(); observer.finish()
    expect(observer.snapshot()).toMatchObject({ oversized_frames: 1, incomplete_frames: 1, malformed_frames: 1,
      terminal_done: 0, revisions: { '0': { count: 1, units: 2 } } })
  })

  it('has a hard diagnostic byte budget and never retains an unbounded line', () => {
    const observer = new NdjsonContentObservation()
    observer.receive(new Uint8Array(2 * 1024 * 1024 + 1).fill(120), 1)
    observer.receive(encode({ type: 'delta', text: 'not observed' }), 2)
    observer.finish()
    expect(observer.snapshot()).toMatchObject({ observation_limited: 1, revisions: {} })
    expect(JSON.stringify(observer).length).toBeLessThan(1000)
  })

  it('accepts a valid unterminated final frame but never invents a terminal event for a cut stream', () => {
    const observer = new NdjsonContentObservation()
    observer.receive(new TextEncoder().encode('{"type":"delta","text":"ok"}'), 10)
    observer.finish()
    expect(observer.snapshot()).toMatchObject({ incomplete_frames: 0, terminal_done: 0,
      revisions: { '0': { count: 1, units: 2, first_ms: 10 } } })
  })

  it('does not attribute an invalid revision or expose an invalid correlation identifier', () => {
    const observer = new NdjsonContentObservation()
    observer.receive(encode({ type: 'turn', revision: 17, client_turn_id: 'private-account' }), 1)
    observer.receive(encode({ type: 'delta', revision: -1, text: 'not attributed' }), 2)
    observer.receive(encode({ type: 'delta', revision: 'private-account', text: 'not attributed' }), 3)
    observer.finish()
    expect(observer.snapshot().revisions).toEqual({})
    expect(JSON.stringify(observer.snapshot())).not.toMatch(/private|attributed/)
  })

  it('records incomplete-error status and retry count without error text', () => {
    const observer = new NdjsonContentObservation()
    observer.receive(encode({ type: 'error', retry_count: 1, rule_ids: ['incomplete_output'],
      message: 'private-user-content-never-logged' }), 5)
    observer.finish()
    expect(observer.snapshot()).toMatchObject({ terminal_error: 1, terminal_done: 0, retry_count: 1, incomplete_output: 1 })
    expect(JSON.stringify(observer.snapshot())).not.toMatch(/private-user-content|rule_ids|message/)
  })
})
