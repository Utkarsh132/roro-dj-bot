'use client'

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { observeMotionVisibility } from '@/lib/motion-visibility'

/**
 * Cover art that comes alive on hover.
 *
 * The still artwork is what loads and what is shown by default. If the producer
 * attached a loop, it fades in while the card is hovered or keyboard-focused,
 * and stops the moment attention leaves.
 *
 * Three things this is careful about:
 *
 * - **The still always renders.** The motion layer sits on top and is only made
 *   visible once it is genuinely ready. A loop that fails to load, or a browser
 *   that refuses to autoplay it, leaves the static cover exactly as it was.
 * - **Nothing is fetched until it is wanted.** A marketplace grid can hold
 *   twenty of these; eagerly loading twenty video loops would cost more than the
 *   rest of the page combined. The source is attached on first hover.
 * - **Focus counts as hover.** Reaching a card by keyboard shows the loop too,
 *   otherwise the feature simply does not exist for anyone not using a mouse.
 */

const reducedMotion = {
  subscribe(onChange: () => void) {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)')
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  },
  getSnapshot: () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  // The server cannot know, and assuming "reduce" means the still is served
  // first and motion is added only once the client confirms it is wanted.
  getServerSnapshot: () => true,
}

export function MotionArtwork({
  stillUrl,
  motionUrl,
  motionKind,
  alt,
  className,
}: {
  stillUrl: string | null
  motionUrl: string | null
  /** 'video' is an MP4 loop; 'animated-image' is an animated WebP. */
  motionKind: 'video' | 'animated-image' | null
  alt: string
  className?: string
}) {
  const prefersReduced = useSyncExternalStore(
    reducedMotion.subscribe,
    reducedMotion.getSnapshot,
    reducedMotion.getServerSnapshot,
  )
  const [active, setActive] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)
  const videoRef = useRef<HTMLVideoElement>(null)

  const enabled = Boolean(motionUrl) && !prefersReduced && !failed

  useEffect(() => {
    const video = videoRef.current
    if (!video || motionKind !== 'video') return

    const stopObserving = observeMotionVisibility(video, visible => {
      if (active && visible) {
        // Refused autoplay retains the existing still artwork.
        void video.play().catch(() => setFailed(true))
      } else {
        video.pause()
        video.currentTime = 0
      }
    })
    return stopObserving
  }, [active, motionKind])

  const show = enabled && active && loaded

  return (
    <div
      className={`relative overflow-hidden ${className ?? ''}`}
      onPointerEnter={() => enabled && setActive(true)}
      onPointerLeave={() => setActive(false)}
      onFocus={() => enabled && setActive(true)}
      onBlur={() => setActive(false)}
    >
      {stillUrl ? (
        // eslint-disable-next-line @next/next/no-img-element -- asset URLs are
        // signed and short-lived, which the next/image loader cannot cache.
        <img
          src={stillUrl}
          alt={alt}
          loading="lazy"
          className="size-full object-cover transition-opacity duration-300"
          style={{ opacity: show ? 0 : 1 }}
        />
      ) : (
        <div className="size-full" style={{ backgroundColor: 'var(--surface-inset)' }} />
      )}

      {/* Rendered only once hovered, so nothing is downloaded for a card the
          visitor never touches. */}
      {enabled && active ? (
        <div
          className="absolute inset-0 transition-opacity duration-300"
          style={{ opacity: show ? 1 : 0 }}
          aria-hidden
        >
          {motionKind === 'video' ? (
            <video
              ref={videoRef}
              src={motionUrl ?? undefined}
              // muted + playsInline are what make autoplay permissible at all on
              // mobile browsers; without both, play() is rejected outright.
              muted
              loop
              playsInline
              preload="none"
              onCanPlay={() => setLoaded(true)}
              onError={() => setFailed(true)}
              className="size-full object-cover"
            />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element -- same reason
            <img
              src={motionUrl ?? ''}
              alt=""
              onLoad={() => setLoaded(true)}
              onError={() => setFailed(true)}
              className="size-full object-cover"
            />
          )}
        </div>
      ) : null}

      {/* A quiet marker so it is discoverable — nobody hovers a card to find out
          whether something might happen. Hidden once the loop is running. */}
      {enabled && !show ? (
        <span
          className="pointer-events-none absolute right-1.5 bottom-1.5 rounded-[var(--radius-pill)] px-1.5 py-0.5 font-mono text-[9px] tracking-[0.18em] uppercase backdrop-blur-sm"
          style={{
            backgroundColor: 'color-mix(in oklab, var(--surface-overlay) 70%, transparent)',
            color: 'var(--text-secondary)',
          }}
        >
          Motion
        </span>
      ) : null}
    </div>
  )
}
