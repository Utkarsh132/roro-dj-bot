'use client'

import Link from 'next/link'
import { Heart, Pause, Play, ShoppingCart } from 'lucide-react'
import { cn, formatCount, formatDuration } from '@/lib/cn'
import { formatMoneyCompact, type Currency } from '@/lib/money'
import { usePlayer, type PlayerTrack } from '@/components/player/player-store'
import { MotionArtwork } from './motion-artwork'

/**
 * A beat in the marketplace grid.
 *
 * Playing from a card loads the whole visible list as the queue, so next and
 * previous walk the results the listener is actually looking at rather than
 * stopping after one track.
 */

export interface BeatCardTrack extends PlayerTrack {
  /** Optional animated cover, played only while the card is hovered or focused. */
  motionUrl?: string | null
  motionKind?: 'video' | 'animated-image' | null
  bpm: number | null
  musicalKey: string | null
  genre: string | null
  mood: string | null
  playCount: number
  saveCount: number
  isSaved?: boolean
  /**
   * The cheapest active tier, resolved on the server. The card only ever sends
   * this id — the price attached to it is the API's business, not the browser's.
   */
  cheapestOptionId?: string | null
}

export interface BeatCardFeedback {
  text: string
  tone: 'success' | 'error'
  action?: { href: string; label: string }
}

interface BeatCardProps {
  track: BeatCardTrack
  queue: BeatCardTrack[]
  /** Live saved state owned by the grid; falls back to the server's value. */
  isSaved?: boolean
  busy?: boolean
  feedback?: BeatCardFeedback | null
  onSave?: (track: BeatCardTrack) => void
  onAddToCart?: (track: BeatCardTrack) => void
}

export function BeatCard({
  track,
  queue,
  isSaved,
  busy = false,
  feedback = null,
  onSave,
  onAddToCart,
}: BeatCardProps) {
  const player = usePlayer()
  const isCurrent = player.current?.id === track.id
  const isPlaying = isCurrent && player.isPlaying
  const saved = isSaved ?? track.isSaved ?? false

  return (
    <article
      className="group flex flex-col overflow-hidden rounded-[var(--radius-card)] border transition-colors"
      style={{
        backgroundColor: 'var(--surface-raised)',
        borderColor: isCurrent ? 'var(--accent)' : 'var(--border-subtle)',
      }}
    >
      <div className="relative aspect-square overflow-hidden" style={{ backgroundColor: 'var(--surface-inset)' }}>
        <MotionArtwork
          stillUrl={track.artworkUrl}
          motionUrl={track.motionUrl ?? null}
          motionKind={track.motionKind ?? null}
          alt=""
          className="duotone size-full transition-transform group-hover:scale-[1.04]"
        />

        <button
          type="button"
          onClick={() => player.playTrack(track, queue)}
          className={cn(
            'absolute inset-0 flex items-center justify-center transition-opacity',
            isPlaying ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
          )}
          style={{ backgroundColor: 'color-mix(in oklab, black 45%, transparent)' }}
          aria-label={isPlaying ? `Pause ${track.title}` : `Play ${track.title}`}
        >
          <span
            className="flex size-12 items-center justify-center rounded-full"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
          >
            {isPlaying ? <Pause className="size-5 fill-current" /> : <Play className="size-5 fill-current" />}
          </span>
        </button>

        {track.durationSeconds ? (
          <span
            className="absolute right-2 bottom-2 rounded-full px-2 py-0.5 font-mono text-[11px] tabular-nums"
            style={{ backgroundColor: 'color-mix(in oklab, black 60%, transparent)', color: 'white' }}
          >
            {formatDuration(track.durationSeconds)}
          </span>
        ) : null}
      </div>

      <div className="flex flex-1 flex-col gap-2 p-3">
        <div className="min-w-0">
          <Link
            href={`/beats/${track.slug}`}
            className="fringe line-clamp-1 text-sm font-semibold hover:underline"
            style={{ color: 'var(--text-primary)' }}
          >
            {track.title}
          </Link>
          <Link
            href={`/u/${track.producerHandle}`}
            className="line-clamp-1 text-xs hover:underline"
            style={{ color: 'var(--text-secondary)' }}
          >
            {track.producerName}
          </Link>
        </div>

        {/* Musical metadata is the thing buyers actually filter on, so it stays
            visible on the card rather than hiding behind a hover state. */}
        <div className="flex flex-wrap gap-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
          {track.bpm ? <Meta>{track.bpm} BPM</Meta> : null}
          {track.musicalKey ? <Meta>{track.musicalKey}</Meta> : null}
          {track.genre ? <Meta>{track.genre}</Meta> : null}
          {track.mood ? <Meta>{track.mood}</Meta> : null}
        </div>

        <div className="mt-auto flex items-center justify-between gap-2 pt-1">
          <span className="text-xs tabular-nums" style={{ color: 'var(--text-muted)' }}>
            {formatCount(track.playCount)} plays · {formatCount(track.saveCount)} saves
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => onSave?.(track)}
              disabled={!onSave || busy}
              aria-pressed={saved}
              className="rounded-full p-1.5 transition-colors hover:bg-[var(--surface-inset)] disabled:opacity-40"
              aria-label={saved ? `Remove ${track.title} from saved` : `Save ${track.title}`}
            >
              <Heart
                className={cn('size-4', saved && 'fill-current')}
                style={saved ? { color: 'var(--accent)' } : undefined}
              />
            </button>
            <button
              type="button"
              onClick={() => onAddToCart?.(track)}
              disabled={!onAddToCart || busy}
              className="rounded-full p-1.5 transition-colors hover:bg-[var(--surface-inset)] disabled:opacity-40"
              aria-label={`Add ${track.title} to cart`}
            >
              <ShoppingCart className="size-4" />
            </button>
          </div>
        </div>

        {feedback ? (
          <p
            role={feedback.tone === 'error' ? 'alert' : 'status'}
            className="text-[11px] leading-snug"
            style={{ color: 'var(--text-primary)' }}
          >
            {feedback.text}
            {feedback.action ? (
              <>
                {' '}
                <Link href={feedback.action.href} className="underline" style={{ color: 'var(--accent)' }}>
                  {feedback.action.label}
                </Link>
              </>
            ) : null}
          </p>
        ) : null}

        <Link
          href={`/beats/${track.slug}`}
          className="rounded-[var(--radius-control)] px-3 py-2 text-center text-xs font-semibold transition-opacity hover:opacity-90"
          style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
        >
          {track.fromPriceMinor !== null
            ? `License from ${formatMoneyCompact(track.fromPriceMinor, (track.currency as Currency) || 'EUR')}`
            : 'View licence options'}
        </Link>
      </div>
    </article>
  )
}

function Meta({ children }: { children: React.ReactNode }) {
  return (
    <span
      className="rounded-full px-1.5 py-0.5"
      style={{ backgroundColor: 'var(--surface-inset)' }}
    >
      {children}
    </span>
  )
}
