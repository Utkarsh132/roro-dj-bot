import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { SpokenAnswerControls, SpokenAnswerSettings } from './SpokenAnswers'
import type { SpokenAnswers } from './useSpokenAnswers'

function speech(overrides: Partial<SpokenAnswers> = {}): SpokenAnswers {
  return {
    readSpectrum: () => false, enabled: false, voice: 'female', available: true, availabilityMessage: 'English · AI-generated speech',
    state: { phase: 'idle', messageKey: null, message: '', chunkIndex: 0, voice: 'female' }, active: false,
    checkingAvailability: false, checkAvailability: vi.fn(), setEnabled: vi.fn(), setVoice: vi.fn(), play: vi.fn(), accepted: vi.fn(), stop: vi.fn(), pause: vi.fn(), resume: vi.fn(), ...overrides }
}
describe('spoken-answer controls', () => {
  it('shows two separately selectable voices and off-by-default new-answer speech', () => {
    const value = renderToStaticMarkup(<SpokenAnswerSettings speech={speech()} />)
    expect(value).toContain('RORO Female'); expect(value).toContain('RORO Male'); expect(value).toContain('Speak new answers')
    expect(value).not.toContain(' checked=')
  })
  it('renders restored history as an explicit Play action without starting speech', () => {
    const controller = speech()
    const value = renderToStaticMarkup(<SpokenAnswerControls speech={controller} reference={{ session_id: 'history', message_id: 12 }} messageKey="restored-1" />)
    expect(value).toContain('Play answer'); expect(controller.play).not.toHaveBeenCalled(); expect(controller.accepted).not.toHaveBeenCalled()
  })
  it('shows a single browser-unlock action and no false playing state', () => {
    const value = renderToStaticMarkup(<SpokenAnswerControls speech={speech({ active: true,
      state: { phase: 'blocked', messageKey: 'answer', message: 'Choose Play to enable audio.', voice: 'female', chunkIndex: 0 } })}
      reference={{ session_id: 'current', client_turn_id: 'turn' }} messageKey="answer" />)
    expect(value).toContain('Play / enable audio'); expect(value).not.toContain('Pause spoken answer'); expect(value).toContain('Stop audio')
  })
  it('keeps speech-only retry available on an accepted answer', () => {
    const value = renderToStaticMarkup(<SpokenAnswerControls speech={speech({
      state: { phase: 'failed', messageKey: 'answer', message: 'Speech failed; written answer remains available.', voice: 'female', chunkIndex: 0 } })}
      reference={{ session_id: 'current', client_turn_id: 'turn' }} messageKey="answer" />)
    expect(value).toContain('Retry speech'); expect(value).toContain('written answer remains available'); expect(value).not.toContain('Regenerate')
  })
})
