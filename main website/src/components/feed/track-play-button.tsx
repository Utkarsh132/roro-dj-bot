'use client'

import { Pause, Play } from 'lucide-react'
import { usePlayer, type PlayerTrack } from '@/components/player/player-store'

/**
 * The play affordance on a feed post that carries a track.
 *
 * The queue passed in is every playable track currently on screen, so playing
 * from the feed keeps next/previous walking the same list the reader can see.
 * A post whose track has no preview never renders this button at all — the page
 * decides that, because a play control that cannot play is a dead control.
 */
export function TrackPlayButton({
  track,
  queue,
}: {
  track: PlayerTrack
  queue: PlayerTrack[]
}) {
  const player = usePlayer()
  const isCurrent = player.current?.id === track.id
  const isPlaying = isCurrent && player.isPlaying

  return (
    <button
      type="button"
      onClick={() => (isCurrent ? player.toggle() : player.playTrack(track, queue))}
      aria-label={isPlaying ? `Pause ${track.title}` : `Play ${track.title}`}
      className="flex size-11 shrink-0 items-center justify-center rounded-full transition-opacity hover:opacity-90"
      style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
    >
      {isPlaying ? (
        <Pause aria-hidden="true" className="size-5 fill-current" />
      ) : (
        <Play aria-hidden="true" className="size-5 fill-current" />
      )}
    </button>
  )
}
