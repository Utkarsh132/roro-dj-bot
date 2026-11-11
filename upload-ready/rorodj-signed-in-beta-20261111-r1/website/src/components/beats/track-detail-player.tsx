'use client'

import { Pause, Play } from 'lucide-react'
import { formatDuration } from '@/lib/cn'
import { usePlayer, type PlayerTrack } from '@/components/player/player-store'
import { Waveform } from '@/components/player/waveform'

/**
 * The detail page's transport.
 *
 * It drives the same global player as the marketplace cards rather than owning
 * an audio element of its own, so navigating here from a playing card does not
 * start a second stream. Progress is read from the player only while this track
 * is the loaded one; otherwise the bar sits at zero instead of showing another
 * track's position.
 */
export function TrackDetailPlayer({ track, queue }: { track: PlayerTrack; queue: PlayerTrack[] }) {
  const player = usePlayer()
  const isCurrent = player.current?.id === track.id
  const isPlaying = isCurrent && player.isPlaying

  // The element's own duration wins once metadata has loaded; the stored value
  // covers the window before the audio is touched at all.
  const duration = isCurrent && player.duration > 0 ? player.duration : (track.durationSeconds ?? 0)
  const elapsed = isCurrent ? player.currentTime : 0
  const progress = duration > 0 ? Math.min(1, elapsed / duration) : 0

  return (
    <div
      className="flex items-center gap-3 rounded-[var(--radius-card)] border p-3 sm:gap-4 sm:p-4"
      style={{ backgroundColor: 'var(--surface-raised)', borderColor: 'var(--border-subtle)' }}
    >
      <button
        type="button"
        onClick={() => player.playTrack(track, queue)}
        className="flex size-12 shrink-0 items-center justify-center rounded-full transition-opacity hover:opacity-90 sm:size-14"
        style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
        aria-label={isPlaying ? `Pause ${track.title}` : `Play ${track.title}`}
      >
        {isPlaying ? <Pause className="size-5 fill-current" /> : <Play className="size-5 fill-current" />}
      </button>

      <div className="min-w-0 flex-1">
        <Waveform
          peaks={track.waveformPeaks}
          progress={progress}
          // Seeking is only meaningful once this track is the one loaded in the
          // player; before that there is no timeline to move.
          onSeek={isCurrent && duration > 0 ? (ratio) => player.seek(ratio * duration) : undefined}
          ariaLabel={`Position in ${track.title}`}
        />
        <div
          className="mt-1 flex items-center justify-between font-mono text-[11px] tabular-nums"
          style={{ color: 'var(--text-muted)' }}
        >
          <span>{formatDuration(elapsed)}</span>
          <span>{duration > 0 ? formatDuration(duration) : '--:--'}</span>
        </div>
      </div>
    </div>
  )
}
