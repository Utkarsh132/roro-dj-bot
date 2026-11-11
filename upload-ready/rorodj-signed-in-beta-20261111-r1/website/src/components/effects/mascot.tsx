'use client'

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { observeMotionVisibility } from '@/lib/motion-visibility'

/**
 * RORO — the mascot.
 *
 * A small speaker-cone creature that lives in the corner. Its eyes track the
 * cursor, it bobs on the beat at the same 124 BPM the hero runs at, it blinks on
 * its own, and it reacts when you click. Everything is written to CSS custom
 * properties inside one rAF loop rather than to React state, because a character
 * that re-rendered the page sixty times a second would be a performance bug
 * wearing a face.
 *
 * It can be dismissed, and the choice sticks. A mascot you cannot get rid of is
 * a mascot people come to resent — and it stays out of the way of assistive tech
 * either way, since it conveys nothing a screen reader needs.
 */

const BPM = 124
const BEAT_MS = 60_000 / BPM
const STORAGE_KEY = 'roro.mascot.hidden'

/**
 * The dismissal preference lives in localStorage, which is an external store,
 * so it is read as one. Reading it into state from an effect instead would mean
 * rendering the mascot and then immediately un-rendering it for anyone who had
 * already dismissed it — a visible flash of exactly the thing they asked to be
 * rid of, and a synchronous setState in an effect besides.
 *
 * The server has no localStorage, so its snapshot is `true`: hidden. That way
 * the first client paint agrees with the server markup, and the mascot appears
 * only once we know it is wanted.
 */
const dismissal = {
  subscribe(onChange: () => void) {
    window.addEventListener('storage', onChange)
    window.addEventListener('roro:mascot-dismissed', onChange)
    return () => {
      window.removeEventListener('storage', onChange)
      window.removeEventListener('roro:mascot-dismissed', onChange)
    }
  },
  getSnapshot: () => window.localStorage.getItem(STORAGE_KEY) === '1',
  getServerSnapshot: () => true,
}

export function Mascot() {
  const rootRef = useRef<HTMLDivElement>(null)
  const pupilsRef = useRef<SVGGElement>(null)
  const bodyRef = useRef<SVGGElement>(null)
  const hidden = useSyncExternalStore(
    dismissal.subscribe,
    dismissal.getSnapshot,
    dismissal.getServerSnapshot,
  )
  const [reacting, setReacting] = useState(false)

  useEffect(() => {
    if (hidden) return
    const root = rootRef.current
    if (!root) return

    const pointer = { x: 0.5, y: 0.5 }
    let frame: number | null = null
    let blinkUntil = 0
    let nextBlink = performance.now() + 2600

    function onPointerMove(event: PointerEvent) {
      pointer.x = event.clientX / window.innerWidth
      pointer.y = event.clientY / window.innerHeight
    }

    function tick(now: number) {
      const body = bodyRef.current
      const pupils = pupilsRef.current

      if (body) {
        // Bob on the beat: quick attack, exponential decay, same envelope the
        // hero uses so the whole page pulses together.
        const phase = (now % BEAT_MS) / BEAT_MS
        const kick = phase < 0.08 ? phase / 0.08 : Math.exp(-(phase - 0.08) * 5.5)
        const squash = 1 + kick * 0.09
        body.setAttribute(
          'transform',
          `translate(0 ${(-kick * 4).toFixed(2)}) scale(${(2 - squash).toFixed(3)} ${squash.toFixed(3)})`,
        )
      }

      if (pupils) {
        const root = rootRef.current
        if (root) {
          // Eyes follow the cursor in screen space, clamped so they stay in
          // their sockets rather than sliding off the face.
          const rect = root.getBoundingClientRect()
          const dx = pointer.x * window.innerWidth - (rect.left + rect.width / 2)
          const dy = pointer.y * window.innerHeight - (rect.top + rect.height / 2)
          const distance = Math.hypot(dx, dy) || 1
          const reach = Math.min(distance, 260) / 260
          pupils.setAttribute(
            'transform',
            `translate(${((dx / distance) * 3.4 * reach).toFixed(2)} ${((dy / distance) * 2.6 * reach).toFixed(2)})`,
          )
        }

        if (now > nextBlink) {
          blinkUntil = now + 130
          nextBlink = now + 2400 + (now % 1700)
        }
        pupils.style.opacity = now < blinkUntil ? '0.1' : '1'
      }

      frame = requestAnimationFrame(tick)
    }

    const stopObserving = observeMotionVisibility(root, active => {
      if (frame !== null) cancelAnimationFrame(frame)
      frame = null
      window.removeEventListener('pointermove', onPointerMove)
      if (active) {
        window.addEventListener('pointermove', onPointerMove, { passive: true })
        frame = requestAnimationFrame(tick)
      }
    }, { minWidth: 768 })

    return () => {
      stopObserving()
    }
  }, [hidden])

  if (hidden) return null

  function dismiss() {
    window.localStorage.setItem(STORAGE_KEY, '1')
    // `storage` only fires in *other* tabs, so this tab is told explicitly.
    window.dispatchEvent(new Event('roro:mascot-dismissed'))
  }

  function poke() {
    setReacting(true)
    window.setTimeout(() => setReacting(false), 620)
  }

  return (
    <div
      ref={rootRef}
      // Bottom right, above the fixed player. It used to sit bottom left, where
      // it covered the body copy of every left-aligned section — a decoration
      // that obscures the text is worse than no decoration.
      className="fixed right-4 bottom-(--spacing-player) z-[60] hidden select-none md:block"
      style={{ marginBottom: '0.75rem' }}
    >
      <div className="group relative">
        <button
          type="button"
          onClick={poke}
          aria-label="Poke the RORO mascot"
          className="block transition-transform active:scale-95"
        >
          <svg width="76" height="84" viewBox="0 0 76 84" fill="none">
            <defs>
              <radialGradient id="roro-cone" cx="50%" cy="38%" r="65%">
                <stop offset="0%" stopColor="var(--accent)" />
                <stop offset="70%" stopColor="var(--color-purple-700)" />
                <stop offset="100%" stopColor="var(--color-ink-950)" />
              </radialGradient>
              <linearGradient id="roro-cab" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--color-ink-800)" />
                <stop offset="100%" stopColor="var(--color-ink-950)" />
              </linearGradient>
            </defs>

            {/* Sound rings, only while reacting to a poke. */}
            {reacting ? (
              <g stroke="var(--accent)" fill="none" opacity="0.8">
                <circle cx="38" cy="40" r="30" strokeWidth="2">
                  <animate attributeName="r" from="24" to="44" dur="0.6s" fill="freeze" />
                  <animate attributeName="opacity" from="0.8" to="0" dur="0.6s" fill="freeze" />
                </circle>
                <circle cx="38" cy="40" r="24" strokeWidth="1.5">
                  <animate attributeName="r" from="18" to="38" dur="0.6s" begin="0.1s" fill="freeze" />
                  <animate attributeName="opacity" from="0.6" to="0" dur="0.6s" begin="0.1s" fill="freeze" />
                </circle>
              </g>
            ) : null}

            <g ref={bodyRef} style={{ transformOrigin: '38px 62px' }}>
              {/* Cabinet */}
              <rect x="10" y="14" width="56" height="60" rx="9" fill="url(#roro-cab)" stroke="var(--border-strong)" />
              {/* Driver */}
              <circle cx="38" cy="40" r="20" fill="url(#roro-cone)" />
              <circle cx="38" cy="40" r="20" fill="none" stroke="var(--color-ink-1000)" strokeOpacity="0.5" />
              <circle cx="38" cy="40" r="7" fill="var(--color-ink-1000)" opacity="0.85" />

              {/* Eyes, on the dust cap */}
              <g ref={pupilsRef} style={{ transition: 'opacity 90ms linear' }}>
                <circle cx="33" cy="38" r="2.6" fill="var(--color-ink-50)" />
                <circle cx="43" cy="38" r="2.6" fill="var(--color-ink-50)" />
              </g>

              {/* Port and a status LED that breathes */}
              <rect x="26" y="66" width="24" height="4" rx="2" fill="var(--color-ink-1000)" opacity="0.7" />
              <circle cx="58" cy="21" r="2.4" fill="var(--accent)" className="live-dot" />
            </g>

            {/* Feet */}
            <rect x="18" y="74" width="10" height="5" rx="2.5" fill="var(--color-ink-900)" />
            <rect x="48" y="74" width="10" height="5" rx="2.5" fill="var(--color-ink-900)" />
          </svg>
        </button>

        <button
          type="button"
          onClick={dismiss}
          aria-label="Hide the mascot"
          className="absolute -top-1 -right-1 rounded-full px-1.5 pb-0.5 text-[11px] leading-none opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
          style={{
            backgroundColor: 'var(--surface-overlay)',
            color: 'var(--text-muted)',
            border: '1px solid var(--border-subtle)',
          }}
        >
          ×
        </button>
      </div>
    </div>
  )
}
