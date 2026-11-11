'use client'

import { useEffect, useRef } from 'react'
import { observeMotionVisibility } from '@/lib/motion-visibility'

/** The existing CSS poster and banner geometry remain the first paint.
 * Decorative decoding starts only in view and pauses offscreen/background.
 * preload=none leaves reduced-motion visitors on the same still frame.
 * The original H.264/WebM encodes are deliberately unchanged.
 */
export function BannerVideo({ name, className }: { name: string; className?: string }) {
  const video = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const element = video.current
    if (!element) return
    return observeMotionVisibility(element, active => {
      if (active) void element.play().catch(() => { /* Existing poster handles refused autoplay. */ })
      else element.pause()
    })
  }, [name])
  return (
    <span className={className} aria-hidden>
      <video ref={video} muted loop playsInline preload="none" className="banner-video">
        <source src={`/brand/${name}.mp4`} type="video/mp4" />
        <source src={`/brand/${name}.webm`} type="video/webm" />
      </video>
    </span>
  )
}
