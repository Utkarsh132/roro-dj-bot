'use client'

import { useEffect, useRef } from 'react'

/**
 * Click feedback — a note and a ripple, tuned to a scale.
 *
 * Every click sends a ring outward and floats a note glyph up from the point.
 * The glyph is picked from a pentatonic run that advances with each click, so a
 * burst of clicks reads as a melody climbing rather than as random symbols.
 *
 * Deliberately silent. Playing actual audio on click would fight the global
 * player, which is the one thing on this site allowed to make noise.
 *
 * Rendered on one canvas above the page and below the player. Pointer-events
 * are off, it is hidden from assistive tech, and it does nothing at all for
 * anyone who has asked for reduced motion.
 */

interface Note {
  x: number
  y: number
  born: number
  glyph: string
  hue: number
  drift: number
}

interface Ripple {
  x: number
  y: number
  born: number
}

const GLYPHS = ['♪', '♫', '♩', '♬', '𝄞']
const NOTE_MS = 1100
const RIPPLE_MS = 620

export function ClickNotes() {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const context = canvas.getContext('2d')
    if (!context) return

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')

    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const notes: Note[] = []
    const ripples: Ripple[] = []
    let frame: number | null = null
    let step = 0

    function resize() {
      canvas!.width = Math.floor(window.innerWidth * dpr)
      canvas!.height = Math.floor(window.innerHeight * dpr)
      canvas!.style.width = `${window.innerWidth}px`
      canvas!.style.height = `${window.innerHeight}px`
      context!.setTransform(dpr, 0, 0, dpr, 0, 0)
    }

    function token(name: string, fallback: string): string {
      const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
      return value || fallback
    }

    function onPointerDown(event: PointerEvent) {
      if (document.hidden || reduced.matches) return
      // Ignore synthetic clicks with no real position, which fire from things
      // like keyboard activation and would drop a note in the top-left corner.
      if (event.clientX === 0 && event.clientY === 0) return

      const now = performance.now()
      ripples.push({ x: event.clientX, y: event.clientY, born: now })
      notes.push({
        x: event.clientX,
        y: event.clientY,
        born: now,
        // Walking the scale rather than picking at random is what makes a run
        // of clicks sound like a phrase instead of noise.
        glyph: GLYPHS[step % GLYPHS.length],
        hue: (step % 5) / 4,
        drift: (step % 2 === 0 ? 1 : -1) * (12 + (step % 3) * 9),
      })
      step += 1
      // Bursty input cannot create unbounded drawing work.
      if (notes.length > 24) notes.shift()
      if (ripples.length > 24) ripples.shift()

      if (frame === null) frame = requestAnimationFrame(tick)
    }

    function tick(now: number) {
      context!.clearRect(0, 0, window.innerWidth, window.innerHeight)

      const accent = token('--accent', '#f5a83c')
      const secondary = token('--secondary', '#a983f0')

      for (let i = ripples.length - 1; i >= 0; i -= 1) {
        const ripple = ripples[i]
        // A queued frame's timestamp can predate a pointer event handled in
        // that frame. New effects start at age zero, never before their birth.
        const age = Math.max(0, (now - ripple.born) / RIPPLE_MS)
        if (age >= 1) {
          ripples.splice(i, 1)
          continue
        }
        // Ease-out radius with fading stroke: a struck-surface ring.
        const radius = 6 + (1 - (1 - age) ** 3) * 52
        context!.beginPath()
        context!.arc(ripple.x, ripple.y, radius, 0, Math.PI * 2)
        context!.strokeStyle = accent
        context!.globalAlpha = (1 - age) * 0.5
        context!.lineWidth = 2 * (1 - age) + 0.4
        context!.stroke()
      }

      for (let i = notes.length - 1; i >= 0; i -= 1) {
        const note = notes[i]
        const age = Math.max(0, (now - note.born) / NOTE_MS)
        if (age >= 1) {
          notes.splice(i, 1)
          continue
        }
        const rise = age * 64
        const sway = Math.sin(age * Math.PI * 2) * note.drift
        context!.font = `${(20 + note.hue * 12).toFixed(0)}px ui-sans-serif, system-ui, sans-serif`
        context!.fillStyle = note.hue > 0.5 ? secondary : accent
        context!.globalAlpha = (1 - age) * 0.85
        context!.fillText(note.glyph, note.x + sway - 8, note.y - rise)
      }

      context!.globalAlpha = 1

      frame =
        notes.length > 0 || ripples.length > 0 ? requestAnimationFrame(tick) : null
    }

    resize()
    function suspend() {
      if (!document.hidden && !reduced.matches) return
      if (frame !== null) cancelAnimationFrame(frame)
      frame = null
      notes.length = 0
      ripples.length = 0
      context!.clearRect(0, 0, window.innerWidth, window.innerHeight)
    }
    window.addEventListener('resize', resize)
    window.addEventListener('pointerdown', onPointerDown, { passive: true })
    document.addEventListener('visibilitychange', suspend)
    reduced.addEventListener('change', suspend)

    return () => {
      if (frame !== null) cancelAnimationFrame(frame)
      window.removeEventListener('resize', resize)
      window.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('visibilitychange', suspend)
      reduced.removeEventListener('change', suspend)
    }
  }, [])

  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      className="pointer-events-none fixed inset-0 z-[65]"
    />
  )
}
