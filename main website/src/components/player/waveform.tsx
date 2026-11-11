'use client'

import { useCallback, useMemo, useRef } from 'react'
import { cn } from '@/lib/cn'

/**
 * Waveform scrubber.
 *
 * Peaks are precomputed by the audio pipeline at upload and passed in — this
 * component never decodes audio. When a track has no stored peaks (still
 * processing) it renders a flat placeholder rather than inventing a shape,
 * so the UI never implies data it does not have.
 */

interface WaveformProps {
  peaks: number[] | null
  progress: number
  onSeek?: (ratio: number) => void
  className?: string
  barCount?: number
  ariaLabel?: string
}

export function Waveform({
  peaks,
  progress,
  onSeek,
  className,
  barCount = 96,
  ariaLabel = 'Track position',
}: WaveformProps) {
  const containerRef = useRef<HTMLDivElement>(null)

  // Resample the stored peaks down to the number of bars we actually draw.
  // Averaging rather than sampling keeps quiet passages visible.
  const bars = useMemo(() => {
    if (!peaks || peaks.length === 0) return null
    if (peaks.length === barCount) return peaks

    const bucketSize = peaks.length / barCount
    return Array.from({ length: barCount }, (_, i) => {
      const start = Math.floor(i * bucketSize)
      const end = Math.max(start + 1, Math.floor((i + 1) * bucketSize))
      let sum = 0
      for (let j = start; j < end && j < peaks.length; j += 1) sum += peaks[j]
      return sum / (end - start)
    })
  }, [peaks, barCount])

  const seekFromClientX = useCallback(
    (clientX: number) => {
      const element = containerRef.current
      if (!element || !onSeek) return
      const rect = element.getBoundingClientRect()
      if (rect.width === 0) return
      onSeek(Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)))
    },
    [onSeek],
  )

  const interactive = Boolean(onSeek)

  return (
    <div
      ref={containerRef}
      className={cn(
        'relative flex h-10 w-full items-center gap-px',
        interactive && 'cursor-pointer',
        className,
      )}
      onPointerDown={(event) => {
        if (!interactive) return
        event.currentTarget.setPointerCapture(event.pointerId)
        seekFromClientX(event.clientX)
      }}
      onPointerMove={(event) => {
        // Only drag-scrub while the pointer is held down.
        if (!interactive || event.buttons !== 1) return
        seekFromClientX(event.clientX)
      }}
      role={interactive ? 'slider' : 'img'}
      aria-label={ariaLabel}
      aria-valuemin={interactive ? 0 : undefined}
      aria-valuemax={interactive ? 100 : undefined}
      aria-valuenow={interactive ? Math.round(progress * 100) : undefined}
      tabIndex={interactive ? 0 : undefined}
      onKeyDown={(event) => {
        if (!onSeek) return
        if (event.key === 'ArrowRight') onSeek(Math.min(1, progress + 0.02))
        if (event.key === 'ArrowLeft') onSeek(Math.max(0, progress - 0.02))
      }}
    >
      {bars === null ? (
        <div
          className="h-[3px] w-full rounded-full"
          style={{ backgroundColor: 'var(--waveform-track)' }}
          aria-label="Waveform not available yet"
        />
      ) : (
        bars.map((peak, index) => {
          const played = index / bars.length < progress
          // A floor keeps silent sections from disappearing entirely.
          const height = Math.max(0.08, Math.min(1, peak))
          return (
            <span
              key={index}
              className="flex-1 rounded-full transition-[background-color] duration-150"
              style={{
                height: `${height * 100}%`,
                backgroundColor: played ? 'var(--waveform-played)' : 'var(--waveform-track)',
              }}
            />
          )
        })
      )}
    </div>
  )
}
