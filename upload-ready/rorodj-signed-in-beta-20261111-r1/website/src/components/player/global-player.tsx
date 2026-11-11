'use client'

import Link from 'next/link'
import { useEffect, useRef } from 'react'
import {
  Heart,
  ListMusic,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react'
import { cn, formatDuration } from '@/lib/cn'
import { formatMoneyCompact, type Currency } from '@/lib/money'
import { usePlayer } from './player-store'
import { csrfToken } from '@/components/cart/cart-client'
import { Waveform } from './waveform'

/**
 * The persistent bottom player.
 *
 * Rendered once in the root layout, above the router, so it survives every
 * navigation. It reports play events to the backend, but only once a listen
 * has actually met the eligibility threshold — the server decides eligibility
 * again on receipt, so this is an optimisation, not the authority.
 */

/** Mirrors the server rule: 30s, or half the track for anything shorter. */
function eligibilityThreshold(durationSeconds: number): number {
  return Math.min(30, durationSeconds > 0 ? durationSeconds / 2 : 30)
}

export function GlobalPlayer() {
  const player = usePlayer()
  const { current, isPlaying, currentTime, duration, listenedSeconds, playReported } = player
  const reportedRef = useRef<Set<string>>(new Set())

  // Report an eligible play once per track load. The server re-validates and
  // deduplicates, so a replayed or forged request changes nothing.
  useEffect(() => {
    if (!current || playReported) return
    const trackDuration = duration || current.durationSeconds || 0
    if (listenedSeconds < eligibilityThreshold(trackDuration)) return
    if (reportedRef.current.has(current.id)) return

    reportedRef.current.add(current.id)
    void fetch('/api/plays', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-roro-csrf': csrfToken() },
      body: JSON.stringify({
        trackId: current.id,
        secondsPlayed: Math.round(listenedSeconds),
        source: 'player',
      }),
      keepalive: true,
    }).catch(() => {
      // A dropped analytics beacon must never interrupt playback.
    })
  }, [current, listenedSeconds, duration, playReported])

  if (!current) return null

  const total = duration || current.durationSeconds || 0
  const progress = total > 0 ? Math.min(1, currentTime / total) : 0

  return (
    <div
      className="global-audio-player fixed inset-x-0 z-50 border-t"
      style={{
        backgroundColor: 'color-mix(in oklab, var(--surface-raised) 98%, transparent)',
        borderColor: 'var(--border-subtle)',
      }}
      role="region"
      aria-label="Audio player"
    >
      <div className="shell-wide flex flex-wrap items-center gap-x-3 gap-y-0 py-2 sm:flex-nowrap sm:gap-4 sm:py-2.5">
        {/* Artwork + track identity */}
        <div className="flex min-w-0 flex-1 items-center gap-3 sm:w-64 sm:flex-none">
          <Link
            href={`/beats/${current.slug}`}
            className="relative size-11 shrink-0 overflow-hidden rounded-md"
            style={{ backgroundColor: 'var(--surface-inset)' }}
          >
            {current.artworkUrl ? (
              // eslint-disable-next-line @next/next/no-img-element -- artwork URLs are signed and short-lived, so the image optimiser cannot cache them
              <img
                src={current.artworkUrl}
                alt=""
                className="size-full object-cover"
                loading="lazy"
              />
            ) : null}
          </Link>
          <div className="min-w-0 flex-1">
            <Link
              href={`/beats/${current.slug}`}
              className="line-clamp-1 text-sm font-medium hover:underline"
              style={{ color: 'var(--text-primary)' }}
            >
              {current.title}
            </Link>
            <Link
              href={`/u/${current.producerHandle}`}
              className="line-clamp-1 text-xs hover:underline"
              style={{ color: 'var(--text-secondary)' }}
            >
              {current.producerName}
            </Link>
          </div>
        </div>

        {/* Transport + waveform */}
        <div className="flex min-w-0 items-center gap-3 sm:flex-1">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={player.previous}
              className="hidden rounded-full p-2 transition-colors hover:bg-[var(--surface-inset)] sm:block"
              aria-label="Previous track"
            >
              <SkipBack className="size-4" />
            </button>
            <button
              type="button"
              onClick={player.toggle}
              className="flex size-11 items-center justify-center rounded-full transition-transform hover:scale-105 active:scale-95"
              style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
              aria-label={isPlaying ? 'Pause' : 'Play'}
            >
              {isPlaying ? (
                <Pause className="size-4 fill-current" />
              ) : (
                <Play className="size-4 fill-current" />
              )}
            </button>
            <button
              type="button"
              onClick={player.next}
              className="hidden rounded-full p-2 transition-colors hover:bg-[var(--surface-inset)] sm:block"
              aria-label="Next track"
            >
              <SkipForward className="size-4" />
            </button>
          </div>

          <span
            className="hidden w-10 shrink-0 text-right font-mono text-xs tabular-nums sm:block"
            style={{ color: 'var(--text-muted)' }}
          >
            {formatDuration(currentTime)}
          </span>

          <Waveform
            peaks={current.waveformPeaks}
            progress={progress}
            onSeek={(ratio) => player.seek(ratio * total)}
            className="hidden h-8 min-w-0 flex-1 sm:flex"
          />

          <span
            className="hidden w-10 shrink-0 font-mono text-xs tabular-nums sm:block"
            style={{ color: 'var(--text-muted)' }}
          >
            {formatDuration(total)}
          </span>
        </div>

        {/* Volume, queue, licence */}
        <div className="flex shrink-0 items-center gap-1 sm:gap-2">
          <button
            type="button"
            onClick={player.toggleMute}
            className="hidden rounded-full p-2 transition-colors hover:bg-[var(--surface-inset)] md:block"
            aria-label={player.isMuted ? 'Unmute' : 'Mute'}
          >
            {player.isMuted ? <VolumeX className="size-4" /> : <Volume2 className="size-4" />}
          </button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={player.isMuted ? 0 : player.volume}
            onChange={(event) => player.setVolume(Number.parseFloat(event.target.value))}
            className="hidden w-20 accent-[var(--accent)] md:block"
            aria-label="Volume"
          />

          <span
            className="hidden items-center gap-1 text-xs lg:flex"
            style={{ color: 'var(--text-muted)' }}
            title={`${player.queue.length} in queue`}
          >
            <ListMusic className="size-4" />
            {player.queue.length}
          </span>

          {current.fromPriceMinor !== null ? (
            <Link
              href={`/beats/${current.slug}`}
              className="hidden rounded-[var(--radius-control)] px-3 py-2 text-xs font-semibold whitespace-nowrap transition-opacity hover:opacity-90 sm:block"
              style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
            >
              License {formatMoneyCompact(current.fromPriceMinor, current.currency as Currency)}+
            </Link>
          ) : null}

          <button
            type="button"
            onClick={player.clear}
            className="flex size-11 items-center justify-center rounded-full transition-colors hover:bg-[var(--surface-inset)]"
            aria-label="Close player"
          >
            <X className="size-4" />
          </button>
        </div>
        <div className="flex w-full items-center gap-2 sm:hidden">
          <span className="font-mono text-[11px] tabular-nums">{formatDuration(currentTime)}</span>
          <input type="range" min={0} max={total || 0} step={0.1}
            value={Math.min(currentTime, total || 0)} disabled={total <= 0}
            onChange={event => player.seek(Number(event.target.value))}
            aria-label="Seek track" aria-valuetext={`${formatDuration(currentTime)} of ${formatDuration(total)}`}
            className="h-8 min-w-0 flex-1 accent-[var(--accent)]" />
          <span className="font-mono text-[11px] tabular-nums">{formatDuration(total)}</span>
        </div>
      </div>

      {player.error ? (
        <p className="px-5 pb-2 text-xs" style={{ color: 'var(--color-danger-500)' }} role="alert">
          {player.error}
        </p>
      ) : null}
    </div>
  )
}

/** Re-exported so track cards can share the heart affordance styling. */
export function SaveHeartIcon({ filled, className }: { filled: boolean; className?: string }) {
  return <Heart className={cn('size-4', filled && 'fill-current', className)} />
}
