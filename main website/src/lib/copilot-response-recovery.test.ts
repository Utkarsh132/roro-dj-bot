import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { ResponseFailure, canCompactRetry, compactRetry, restartBudgetedRequest, COMPACT_RETRY_INSTRUCTION, RECORDER_RELEASE_ENABLED, FILE_TRANSCRIPTION_RELEASE_ENABLED } from '../components/lyrics/copilot/responseRecovery'
import * as api from '../components/lyrics/copilot/api'

const details = { code: 'response_constraint_failed', rule_ids: ['incomplete_output'],
  recovery: { kind: 'compact_retry', requires_user_action: true, saved: false, preserves_requirements: true } }
const draft = () => ({ turnId: 'old-turn', text: 'Give four original three-word titles. Exclude "moon".',
  instructions: [{ id: 'first', text: 'Make it five instead.' }, { id: 'second', text: 'Keep the railway setting.' }],
  incomplete: true, audioAnalysisId: 'owned-audio', studio: { eq_bypassed: true } })

describe('explicit incomplete-answer recovery', () => {
  afterEach(() => { api.clearAuthentication(); vi.unstubAllGlobals() })
  it('offers compact recovery only for the known failed-unsaved protocol', () => {
    expect(new ResponseFailure('Incomplete', details).incomplete).toBe(true)
    for (const invalid of [null, { code: 'auth_expired' }, { ...details, recovery: null },
      { ...details, recovery: { ...details.recovery, saved: true } },
      { ...details, rule_ids: ['words'] }, { ...details, code: 'provider_unavailable' }]) {
      expect(new ResponseFailure('Failed', invalid).incomplete).toBe(false)
    }
  })
  it('preserves the complete original task, ordered updates and owned audio context', () => {
    const original = draft(); const before = structuredClone(original)
    let sequence = 0
    const next = compactRetry(original, () => `new-${++sequence}`)!
    expect(next.turnId).toBe('new-1')
    expect(next.text).toBe(before.text)
    expect(next.instructions.slice(0, 2)).toEqual(before.instructions)
    expect(next.instructions.at(-1)).toEqual({ id: 'new-2', text: COMPACT_RETRY_INSTRUCTION })
    expect(next.audioAnalysisId).toBe(before.audioAnalysisId)
    expect(next.studio).toEqual(before.studio)
    expect(next.incomplete).toBe(false)
    expect(original).toEqual(before)
    expect(next.instructions[0]).not.toBe(original.instructions[0])
    expect(canCompactRetry(next)).toBe(false)
  })
  it('refuses overflow rather than deleting instructions or truncating user text', () => {
    const full = { ...draft(), instructions: Array.from({ length: 16 }, (_, i) => ({ id: String(i), text: 'Retain this instruction.' })) }
    expect(canCompactRetry(full)).toBe(false)
    expect(compactRetry(full)).toBeNull()
    const large = { ...draft(), text: 'x'.repeat(8000) }
    expect(compactRetry(large)).toBeNull()
    expect(large.text.length).toBe(8000)
  })
  it('does not turn stopped, ordinary or authentication failures into incomplete recovery', () => {
    expect(compactRetry({ ...draft(), incomplete: false })).toBeNull()
    expect(compactRetry({ ...draft(), incomplete: undefined })).toBeNull()
  })
  it('distinguishes expired logical budgets from incomplete answers and temporary failures', () => {
    const failure = new ResponseFailure('The request timed out', { code: 'request_timeout' })
    expect(failure.budgetExpired).toBe(true)
    expect(failure.incomplete).toBe(false)
    for (const details of [null, {}, { code: 'provider_unavailable' }, { code: 'auth_unavailable' },
      { code: 'generation_recovery_required' }, { message: 'request_timeout' }]) {
      expect(new ResponseFailure('Failed', details).budgetExpired).toBe(false)
    }
  })
  it('starts explicitly budgeted new work without changing the task, updates or owned evidence', () => {
    const original = { ...draft(), budgetExpired: true }
    const before = structuredClone(original)
    expect(canCompactRetry(original)).toBe(false)
    const next = restartBudgetedRequest(original, () => 'new-budgeted-turn')!
    expect(next.turnId).toBe('new-budgeted-turn')
    expect(next.text).toBe(before.text)
    expect(next.instructions).toEqual(before.instructions)
    expect(next.instructions[0]).not.toBe(original.instructions[0])
    expect(next.audioAnalysisId).toBe(before.audioAnalysisId)
    expect(next.studio).toEqual(before.studio)
    expect(next.budgetExpired).toBe(false)
    expect(next.incomplete).toBe(false)
    expect(original).toEqual(before)
    expect(restartBudgetedRequest(next)).toBeNull()
  })
  it('does not silently reset IDs for other failures or reuse an expired ID', () => {
    const id = vi.fn(() => 'new-budgeted-turn')
    expect(restartBudgetedRequest(draft(), id)).toBeNull()
    expect(restartBudgetedRequest({ ...draft(), budgetExpired: false }, id)).toBeNull()
    expect(id).not.toHaveBeenCalled()
    const expired = { ...draft(), budgetExpired: true }
    expect(restartBudgetedRequest(expired, () => expired.turnId)).toBeNull()
    expect(restartBudgetedRequest(expired, () => '')).toBeNull()
  })
  it('keeps the same recovery behavior in all maintained clients', () => {
    const current = readFileSync(path.resolve('src/components/lyrics/copilot/responseRecovery.ts'), 'utf8')
    expect(readFileSync(path.resolve('../frontend/src/responseRecovery.ts'), 'utf8')).toBe(current)
    expect(readFileSync(path.resolve('integrations/dj-bot/src/responseRecovery.ts'), 'utf8')).toBe(current)
  })
  it('excludes the recorder until real microphone acceptance passes', () => {
    expect(RECORDER_RELEASE_ENABLED).toBe(false)
    expect(FILE_TRANSCRIPTION_RELEASE_ENABLED).toBe(false)
    for (const file of ['src/components/lyrics/copilot/App.tsx', 'integrations/dj-bot/src/App.tsx', '../frontend/src/App.tsx']) {
      const source = readFileSync(path.resolve(file), 'utf8')
      expect(source).toContain('{RECORDER_RELEASE_ENABLED && <button')
      expect(source).toContain('{FILE_TRANSCRIPTION_RELEASE_ENABLED && <>')
      expect(source).toContain('enabled: visible && (RECORDER_RELEASE_ENABLED || FILE_TRANSCRIPTION_RELEASE_ENABLED)')
      if (!file.startsWith('src/')) expect(source).toContain('Live microphone capture is not included in this release.')
      expect(source).toContain('transcribeRecording(file)')
      expect(source).toContain('aria-label="Attach audio"')
    }
    const lyricLab = readFileSync(path.resolve('src/components/lyrics/lyric-lab-workspace.tsx'), 'utf8')
    expect(lyricLab).toContain('{!RECORDER_RELEASE_ENABLED')
    expect(lyricLab).toContain('Live microphone capture is not included in this release.')
  })
  it.each([false, true])('keeps incomplete recovery metadata through the website client (streaming=%s)', async streaming => {
    vi.stubGlobal('window', { location: { origin: 'http://localhost:3001' }, dispatchEvent: vi.fn() })
    vi.stubGlobal('document', { cookie: 'roro_csrf=synthetic-csrf' })
    const fetcher = vi.fn(async () => Response.json({ user: { id: 'synthetic-owner', username: 'synthetic' },
      expires_at: '2099-01-01T00:00:00Z', csrf_token: null, access_token: null }))
    vi.stubGlobal('fetch', fetcher)
    await api.currentUser()
    if (streaming) {
      const line = JSON.stringify({ type: 'error', message: 'A complete answer was not returned.', ...details }) + '\n'
      fetcher.mockImplementation(async () => new Response(new ReadableStream({ start(controller) {
        const bytes = new TextEncoder().encode(line); controller.enqueue(bytes.slice(0, 23)); controller.enqueue(bytes.slice(23)); controller.close()
      } })))
    } else fetcher.mockImplementation(async () => Response.json({ detail: 'A complete answer was not returned.', ...details }, { status: 422 }))
    const request = streaming ? api.streamChat('synthetic-conversation', 'producer', 'Synthetic task', () => {})
      : api.sendChat('synthetic-conversation', 'producer', 'Synthetic task')
    await expect(request).rejects.toMatchObject({ name: 'ResponseFailure', incomplete: true })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
  it.each([false, true])('retains timeout recovery without automatic retry or logout (streaming=%s)', async streaming => {
    const dispatch = vi.fn()
    vi.stubGlobal('window', { location: { origin: 'http://localhost:3001' }, dispatchEvent: dispatch })
    vi.stubGlobal('document', { cookie: 'roro_csrf=synthetic-csrf' })
    const fetcher = vi.fn(async () => Response.json({ user: { id: 'synthetic-owner', username: 'synthetic' },
      expires_at: '2099-01-01T00:00:00Z', csrf_token: null, access_token: null }))
    vi.stubGlobal('fetch', fetcher)
    await api.currentUser()
    const details = { code: 'request_timeout', status: 504, retry_after: 1 }
    if (streaming) {
      const line = JSON.stringify({ type: 'error', message: 'The request timed out', ...details }) + '\n'
      fetcher.mockImplementation(async () => new Response(line))
    } else fetcher.mockImplementation(async () => Response.json({ detail: 'The request timed out', ...details }, { status: 504 }))
    const request = streaming ? api.streamChat('synthetic-conversation', 'producer', 'Synthetic task', () => {})
      : api.sendChat('synthetic-conversation', 'producer', 'Synthetic task')
    await expect(request).rejects.toMatchObject({ name: 'ResponseFailure', budgetExpired: true, incomplete: false })
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(dispatch).not.toHaveBeenCalled()
  })
})
