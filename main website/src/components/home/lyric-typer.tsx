'use client'

import { useEffect, useState, useSyncExternalStore } from 'react'

/** The preference is external state, so it is subscribed to rather than read
 *  once — someone turning it on mid-session should see the animation stop. */
const reducedMotion = {
  subscribe(onChange: () => void) {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)')
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  },
  getSnapshot: () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  getServerSnapshot: () => true,
}

/**
 * Lyrics typing themselves, then the match appearing.
 *
 * The card claims RORO reads what you write and finds beats that fit. This
 * shows that happening rather than describing it — a line arrives, the reading
 * resolves underneath, and it starts again with a different line whose reading
 * is genuinely different. Three lines with three outcomes, because one looping
 * example only proves the animation works.
 *
 * The numbers are the real shape of what the lyric service returns: a BPM
 * *range* rather than a single figure, because the analyser estimates from
 * syllable density and cannot honestly claim more precision than that.
 */

interface Sample {
  line: string
  bpm: string
  mood: string
  matches: number
}

const SAMPLES: Sample[] = [
  { line: 'Cold light through the blinds, I keep the radio low', bpm: '84–104', mood: 'Intimate · Brooding', matches: 7 },
  { line: 'Twelve missed calls and the night bus home again', bpm: '132–148', mood: 'Restless · Wired', matches: 11 },
  { line: 'You said forever like it cost you nothing at all', bpm: '68–86', mood: 'Bitter · Slow burn', matches: 5 },
]

const TYPE_MS = 42
const HOLD_MS = 2600
const CLEAR_MS = 18

export function LyricTyper() {
  const [index, setIndex] = useState(0)
  const [typed, setTyped] = useState('')
  const [phase, setPhase] = useState<'typing' | 'holding' | 'clearing'>('typing')
  const reduced = useSyncExternalStore(
    reducedMotion.subscribe,
    reducedMotion.getSnapshot,
    reducedMotion.getServerSnapshot,
  )

  useEffect(() => {
    // Everything here is motion for its own sake, so under reduced motion the
    // first sample is shown complete and nothing animates. Deferred by a timer
    // rather than set synchronously: a setState in the body of an effect is a
    // cascading render, and this runs on every keystroke of the animation.
    if (reduced) {
      const settle = window.setTimeout(() => {
        setTyped(SAMPLES[0].line)
        setPhase('holding')
      }, 0)
      return () => window.clearTimeout(settle)
    }

    const sample = SAMPLES[index]
    let timer: number

    if (phase === 'typing') {
      timer = window.setTimeout(
        () => {
          if (typed.length < sample.line.length) {
            setTyped(sample.line.slice(0, typed.length + 1))
          } else {
            setPhase('holding')
          }
        },
        // A little jitter, so it reads as someone typing rather than as a
        // teleprinter. Derived from the length rather than random, so server
        // and client cannot disagree and it stays deterministic.
        TYPE_MS + (typed.length % 4) * 14,
      )
    } else if (phase === 'holding') {
      timer = window.setTimeout(() => setPhase('clearing'), HOLD_MS)
    } else {
      timer = window.setTimeout(() => {
        if (typed.length > 0) {
          setTyped(typed.slice(0, -1))
        } else {
          setIndex((current) => (current + 1) % SAMPLES.length)
          setPhase('typing')
        }
      }, CLEAR_MS)
    }

    return () => window.clearTimeout(timer)
  }, [typed, phase, index, reduced])

  const sample = SAMPLES[index]
  const resolved = phase === 'holding'

  return (
    <div className="lyric-typer" aria-hidden>
      <p className="lyric-typer-line">
        {typed}
        <span className="lyric-typer-caret" />
      </p>

      {/* The reading. Held out of the flow's height so the card does not jump
          as it appears and disappears. */}
      <div className="lyric-typer-result" data-shown={resolved ? 'true' : 'false'}>
        <span className="lyric-typer-chip">{sample.bpm} BPM</span>
        <span className="lyric-typer-chip">{sample.mood}</span>
        <span className="lyric-typer-chip lyric-typer-chip--match">
          {sample.matches} beats matched
        </span>
      </div>
    </div>
  )
}
