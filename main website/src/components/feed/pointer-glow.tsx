'use client'

import { useEffect, useRef } from 'react'

/**
 * Pointer-reactive ambience.
 *
 * A soft light that follows the cursor and a card that tilts very slightly
 * towards it. Both are written straight to CSS custom properties inside a
 * requestAnimationFrame, never to React state — re-rendering a feed on every
 * pointermove would make the page stutter, which is the opposite of what this
 * effect is for.
 *
 * Disabled outright for coarse pointers (there is no cursor to follow on a
 * phone) and for anyone who has asked for reduced motion.
 */
export function PointerGlow({ children }: { children: React.ReactNode }) {
  const containerRef = useRef<HTMLDivElement>(null)
  const frameRef = useRef<number | null>(null)
  const targetRef = useRef({ x: 0.5, y: 0.2 })
  const currentRef = useRef({ x: 0.5, y: 0.2 })

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const finePointer = window.matchMedia('(pointer: fine)').matches
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (!finePointer || reducedMotion) return

    function onPointerMove(event: PointerEvent) {
      targetRef.current = {
        x: event.clientX / window.innerWidth,
        y: event.clientY / window.innerHeight,
      }
      if (frameRef.current === null) frameRef.current = requestAnimationFrame(tick)
    }

    function tick() {
      const current = currentRef.current
      const target = targetRef.current
      // Ease towards the pointer rather than snapping: the lag is what makes it
      // read as light in a room instead of a cursor sprite.
      current.x += (target.x - current.x) * 0.08
      current.y += (target.y - current.y) * 0.08
      currentRef.current = current

      const element = containerRef.current
      if (element) {
        element.style.setProperty('--pointer-x', `${(current.x * 100).toFixed(2)}%`)
        element.style.setProperty('--pointer-y', `${(current.y * 100).toFixed(2)}%`)
      }

      const settled =
        Math.abs(target.x - current.x) < 0.001 && Math.abs(target.y - current.y) < 0.001
      frameRef.current = settled ? null : requestAnimationFrame(tick)
    }

    window.addEventListener('pointermove', onPointerMove, { passive: true })
    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current)
    }
  }, [])

  return (
    <div ref={containerRef} className="relative" style={{ '--pointer-x': '50%', '--pointer-y': '20%' } as React.CSSProperties}>
      {/* Behind the content and non-interactive, so it can never eat a click. */}
      <div
        aria-hidden
        className="pointer-events-none fixed inset-0 -z-10 transition-opacity duration-500"
        style={{
          background:
            'radial-gradient(600px circle at var(--pointer-x) var(--pointer-y), color-mix(in oklab, var(--accent) 9%, transparent), transparent 65%)',
        }}
      />
      {children}
    </div>
  )
}

/**
 * A card that leans towards the cursor.
 *
 * The rotation is deliberately tiny — a couple of degrees. Anything more starts
 * to fight readability on a feed you are meant to actually read.
 */
export function TiltCard({
  children,
  className,
}: {
  children: React.ReactNode
  className?: string
}) {
  const ref = useRef<HTMLDivElement>(null)

  function onPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const element = ref.current
    if (!element) return
    if (!window.matchMedia('(pointer: fine)').matches) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return

    const rect = element.getBoundingClientRect()
    const x = (event.clientX - rect.left) / rect.width - 0.5
    const y = (event.clientY - rect.top) / rect.height - 0.5

    element.style.transform = `perspective(900px) rotateX(${(-y * 3).toFixed(2)}deg) rotateY(${(x * 3).toFixed(2)}deg)`
    element.style.setProperty('--sheen-x', `${((x + 0.5) * 100).toFixed(1)}%`)
    element.style.setProperty('--sheen-y', `${((y + 0.5) * 100).toFixed(1)}%`)
  }

  function reset() {
    const element = ref.current
    if (element) element.style.transform = ''
  }

  return (
    <div
      ref={ref}
      onPointerMove={onPointerMove}
      onPointerLeave={reset}
      className={className}
      style={{ transition: 'transform 260ms cubic-bezier(0.22, 0.61, 0.36, 1)' }}
    >
      {children}
    </div>
  )
}
