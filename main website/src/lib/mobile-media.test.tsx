import { afterEach, describe, expect, it, vi } from 'vitest'
import { boundedSeek, unloadPlayer } from './player-media'
import { observeMotionVisibility } from './motion-visibility'
import { scheduleVisualFrames } from '../../integrations/dj-bot/src/visualActivity'
import { Input } from '../components/ui/input'
import { Textarea } from '../components/ui/textarea'
import { Select } from '../components/ui/select'

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

describe('mobile player and form semantics', () => {
  it('ends playback, detaches the source and releases loading when closing', () => {
    const order: string[] = []
    const audio = { dataset: { trackId: 'synthetic-track' }, pause: () => order.push('pause'),
      removeAttribute: (key: string) => order.push(`remove:${key}`), load: () => order.push('load') }
    unloadPlayer(audio as unknown as HTMLAudioElement)
    expect(order).toEqual(['pause', 'remove:src', 'load'])
    expect(audio.dataset.trackId).toBeUndefined()
  })
  it.each([[8, 4, 4], [-2, 4, 0], [NaN, 4, 0], [3, Infinity, 0], [2, 4, 2]])('bounds seek %s at duration %s', (value, duration, expected) => {
    expect(boundedSeek(value, duration)).toBe(expected)
  })
  it.each(['input', 'textarea', 'select'])('preserves Field error and description on %s', kind => {
    const props = { 'aria-invalid': true as const, 'aria-describedby': 'synthetic-error' }
    const element = kind === 'input' ? Input(props) : kind === 'textarea' ? Textarea(props) : Select(props).props.children[0]
    expect(element.props['aria-invalid']).toBe(true)
    expect(element.props['aria-describedby']).toBe('synthetic-error')
  })
})

function visibilityFixture() {
  const doc = Object.assign(new EventTarget(), { hidden: false })
  const reduced = Object.assign(new EventTarget(), { matches: false })
  const desktop = Object.assign(new EventTarget(), { matches: true })
  const win = { innerHeight: 800, matchMedia: (query: string) => query.includes('reduced-motion') ? reduced : desktop }
  let intersection: (entries: Array<{ isIntersecting: boolean; intersectionRatio: number }>) => void = () => {}
  const disconnect = vi.fn()
  vi.stubGlobal('window', win); vi.stubGlobal('document', doc)
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: typeof intersection) { intersection = callback }
    observe() {}
    disconnect = disconnect
  })
  const element = { getBoundingClientRect: () => ({ width: 100, height: 100, top: 100, bottom: 200 }) } as unknown as Element
  return { doc, reduced, desktop, element, disconnect, intersect: (active: boolean) => intersection([{ isIntersecting: active, intersectionRatio: active ? 1 : 0 }]) }
}

describe('decorative motion lifecycle', () => {
  it('pauses offscreen/background/reduced-motion and resumes only while eligible', () => {
    const f = visibilityFixture(), changed = vi.fn()
    const stop = observeMotionVisibility(f.element, changed)
    expect(changed).toHaveBeenLastCalledWith(true)
    f.intersect(false); expect(changed).toHaveBeenLastCalledWith(false)
    f.doc.hidden = true; f.doc.dispatchEvent(new Event('visibilitychange'))
    f.intersect(true); expect(changed).toHaveBeenCalledTimes(2)
    f.doc.hidden = false; f.doc.dispatchEvent(new Event('visibilitychange'))
    expect(changed).toHaveBeenLastCalledWith(true)
    f.reduced.matches = true; f.reduced.dispatchEvent(new Event('change'))
    expect(changed).toHaveBeenLastCalledWith(false)
    stop(); expect(f.disconnect).toHaveBeenCalledOnce()
    f.reduced.matches = false; f.reduced.dispatchEvent(new Event('change'))
    expect(changed).toHaveBeenCalledTimes(4)
  })
  it('does not schedule a desktop-only mascot on a phone or initial reduced-motion load', () => {
    const f = visibilityFixture(), changed = vi.fn()
    f.desktop.matches = false
    const stop = observeMotionVisibility(f.element, changed, { minWidth: 768 })
    expect(changed).toHaveBeenCalledExactlyOnceWith(false)
    f.desktop.matches = true; f.desktop.dispatchEvent(new Event('change'))
    expect(changed).toHaveBeenLastCalledWith(true)
    stop(); expect(changed).toHaveBeenLastCalledWith(false)
    f.reduced.matches = true
    const reduced = vi.fn(), stopReduced = observeMotionVisibility(f.element, reduced)
    expect(reduced).toHaveBeenCalledExactlyOnceWith(false)
    stopReduced()
  })
  it('stops Studio frame invalidations in hidden tabs and hidden panels', () => {
    vi.useFakeTimers()
    const doc = Object.assign(new EventTarget(), { hidden: false })
    vi.stubGlobal('document', doc)
    vi.stubGlobal('window', { setInterval, clearInterval })
    const invalidate = vi.fn(), stop = scheduleVisualFrames(true, true, invalidate)
    vi.advanceTimersByTime(1000); expect(invalidate.mock.calls.length).toBeGreaterThan(20)
    doc.hidden = true; doc.dispatchEvent(new Event('visibilitychange'))
    const count = invalidate.mock.calls.length
    vi.advanceTimersByTime(1000); expect(invalidate).toHaveBeenCalledTimes(count)
    doc.hidden = false; doc.dispatchEvent(new Event('visibilitychange'))
    expect(invalidate).toHaveBeenCalledTimes(count + 1)
    stop(); vi.advanceTimersByTime(1000); expect(invalidate).toHaveBeenCalledTimes(count + 1)
    const hidden = vi.fn(), stopHidden = scheduleVisualFrames(false, true, hidden)
    vi.advanceTimersByTime(1000); expect(hidden).not.toHaveBeenCalled(); stopHidden()
  })
})
