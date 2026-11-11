import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ClickNotes } from './click-notes'

const hooks = vi.hoisted(() => ({
  canvas: null as HTMLCanvasElement | null,
  effect: undefined as (() => void | (() => void)) | undefined,
}))

vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useRef: () => ({ current: hooks.canvas }),
  useEffect: (effect: () => void | (() => void)) => { hooks.effect = effect },
}))

function browser() {
  const pending = new Map<number, FrameRequestCallback>()
  const alphas: number[] = []
  let nextFrame = 0
  let alpha = 1
  const context = {
    setTransform: vi.fn(), clearRect: vi.fn(), beginPath: vi.fn(), stroke: vi.fn(),
    arc: vi.fn((_x: number, _y: number, radius: number) => {
      // A real canvas rejects this before the rest of the animation can draw.
      if (radius < 0) throw new DOMException('The radius provided is negative.', 'IndexSizeError')
    }),
    fillText: vi.fn<(glyph: string, x: number, y: number) => void>(),
    get globalAlpha() { return alpha },
    set globalAlpha(value: number) { alpha = value; alphas.push(value) },
  }
  const reduced = Object.assign(new EventTarget(), { matches: false })
  const surface = Object.assign(new EventTarget(), {
    innerWidth: 1024, innerHeight: 768, devicePixelRatio: 1,
    matchMedia: vi.fn(() => reduced),
  })
  const document = Object.assign(new EventTarget(), { hidden: false, documentElement: {} })
  const requestFrame = vi.fn((callback: FrameRequestCallback) => {
    const id = ++nextFrame
    pending.set(id, callback)
    return id
  })
  const cancelFrame = vi.fn((id: number) => { pending.delete(id) })
  hooks.canvas = { style: {}, getContext: () => context } as unknown as HTMLCanvasElement
  vi.stubGlobal('window', surface)
  vi.stubGlobal('document', document)
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '' }))
  vi.stubGlobal('requestAnimationFrame', requestFrame)
  vi.stubGlobal('cancelAnimationFrame', cancelFrame)
  vi.spyOn(performance, 'now').mockReturnValue(1000)

  return {
    context, alphas, pending, reduced, requestFrame, cancelFrame,
    pointer: () => surface.dispatchEvent(Object.assign(new Event('pointerdown'), { clientX: 120, clientY: 180 })),
    frame: (time: number) => {
      const entry = pending.entries().next().value
      if (!entry) throw new Error('Expected an animation frame to be queued.')
      const [id, callback] = entry
      pending.delete(id)
      callback(time)
    },
  }
}

let cleanup: (() => void) | undefined
beforeEach(() => { hooks.effect = undefined })
afterEach(() => {
  cleanup?.()
  cleanup = undefined
  hooks.canvas = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function mount() {
  ClickNotes()
  cleanup = hooks.effect?.() || undefined
  expect(cleanup).toBeTypeOf('function')
}

describe('click note animation timing', () => {
  it('starts new effects at their origin when a queued frame predates the pointer', () => {
    const page = browser()
    mount()
    page.pointer() // performance.now() is 1000; the queued RAF belongs to an earlier frame.

    expect(() => page.frame(970)).not.toThrow()
    expect(page.context.arc).toHaveBeenCalledOnce()
    expect(page.context.arc.mock.calls[0][2]).toBe(6)
    expect(page.context.fillText).toHaveBeenCalledWith('♪', 112, 180)

    page.frame(1030)
    expect(page.context.arc.mock.calls.every(([, , radius]) => radius >= 6)).toBe(true)
    expect(page.alphas.every(value => Number.isFinite(value) && value >= 0 && value <= 1)).toBe(true)
    expect(page.context.fillText.mock.calls[1][2]).toBeLessThan(180)
  })

  it('stops scheduling and drawing once both effects have expired', () => {
    const page = browser()
    mount()
    page.pointer()
    page.frame(1000)
    expect(page.pending.size).toBe(1)
    page.frame(2101)

    expect(page.pending.size).toBe(0)
    expect(page.requestFrame).toHaveBeenCalledTimes(2)
    expect(page.context.arc).toHaveBeenCalledOnce()
    expect(page.context.fillText).toHaveBeenCalledOnce()
  })

  it('cancels an active animation and ignores new pointers while motion is reduced', () => {
    const page = browser()
    mount()
    page.pointer()
    page.reduced.matches = true
    page.reduced.dispatchEvent(new Event('change'))
    page.pointer()

    expect(page.cancelFrame).toHaveBeenCalledOnce()
    expect(page.pending.size).toBe(0)
    expect(page.requestFrame).toHaveBeenCalledOnce()
    expect(page.context.arc).not.toHaveBeenCalled()
    expect(page.context.fillText).not.toHaveBeenCalled()

    page.reduced.matches = false
    page.reduced.dispatchEvent(new Event('change'))
    page.pointer()
    page.frame(1000)
    expect(page.context.arc).toHaveBeenCalledOnce()
    expect(page.context.fillText).toHaveBeenCalledOnce()
  })
})
