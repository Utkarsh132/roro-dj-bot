'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { errorMessage, sendJson } from '@/components/cart/cart-client'
import { BeatCard, type BeatCardFeedback, type BeatCardTrack } from './beat-card'

/**
 * The results grid.
 *
 * A client boundary for two reasons: every card shares one queue reference, so
 * pressing play loads the whole visible result set; and the save and cart writes
 * live here rather than in each card, so one card's pending state cannot get out
 * of step with another's.
 *
 * Saving is optimistic but never authoritative — the heart flips immediately and
 * is then set from the value the service returns (it is idempotent, so a double
 * click settles on the truth), and a failed request puts it back.
 */

interface SaveResponse {
  saved: boolean
  saveCount: number
}

export interface BeatGridProps {
  tracks: BeatCardTrack[]
  /**
   * Whether the viewer has a session. Left undefined by pages that do not know;
   * the request is then sent anyway and the API's own 401 message is shown,
   * which is honest without the page having to guess.
   */
  isSignedIn?: boolean
  /**
   * 'grid' fills the width and wraps — right for a results page.
   *
   * 'marquee' scrolls the row endlessly, looping back to the start. Home rows
   * are capped at eight tracks, and eight cards in a full-bleed auto-fill grid
   * leave a visibly half-empty last row on a wide screen. A loop has no last
   * row to leave empty.
   */
  layout?: 'grid' | 'marquee'
}

export function BeatGrid({ tracks, isSignedIn, layout = 'grid' }: BeatGridProps) {
  const router = useRouter()
  const [isRefreshing, startTransition] = useTransition()
  const [savedById, setSavedById] = useState<Record<string, boolean>>({})
  const [busyId, setBusyId] = useState<string | null>(null)
  const [feedbackById, setFeedbackById] = useState<Record<string, BeatCardFeedback>>({})

  function savedState(track: BeatCardTrack): boolean {
    return savedById[track.id] ?? track.isSaved ?? false
  }

  function setFeedback(trackId: string, feedback: BeatCardFeedback | null): void {
    setFeedbackById((previous) => {
      const next = { ...previous }
      if (feedback) next[trackId] = feedback
      else delete next[trackId]
      return next
    })
  }

  async function toggleSave(track: BeatCardTrack): Promise<void> {
    if (isSignedIn === false) {
      setFeedback(track.id, { text: 'Sign in to save this beat.', tone: 'error' })
      return
    }

    const next = !savedState(track)
    setSavedById((previous) => ({ ...previous, [track.id]: next }))
    setFeedback(track.id, null)
    setBusyId(track.id)

    try {
      const result = await sendJson<SaveResponse>(
        next ? '/api/saved-tracks' : `/api/saved-tracks?trackId=${encodeURIComponent(track.id)}`,
        next ? 'POST' : 'DELETE',
        // The DELETE route reads the id from the query string, so it sends no body.
        next ? { trackId: track.id } : undefined,
      )
      setSavedById((previous) => ({ ...previous, [track.id]: result.saved }))
      startTransition(() => router.refresh())
    } catch (cause) {
      setSavedById((previous) => ({ ...previous, [track.id]: !next }))
      setFeedback(track.id, { text: errorMessage(cause), tone: 'error' })
    } finally {
      setBusyId(null)
    }
  }

  async function addToCart(track: BeatCardTrack): Promise<void> {
    if (!track.cheapestOptionId) {
      setFeedback(track.id, {
        text: 'No licence tier is on sale for this beat yet.',
        tone: 'error',
      })
      return
    }

    setFeedback(track.id, null)
    setBusyId(track.id)

    try {
      // Ids only: the tier carries the price, currency and seller on the server.
      await sendJson('/api/cart/items', 'POST', {
        kind: 'TRACK_LICENCE',
        trackId: track.id,
        optionId: track.cheapestOptionId,
        quantity: 1,
      })
      setFeedback(track.id, {
        text: 'Added to your cart.',
        tone: 'success',
        action: { href: '/cart', label: 'Go to cart' },
      })
      startTransition(() => router.refresh())
    } catch (cause) {
      setFeedback(track.id, { text: errorMessage(cause), tone: 'error' })
    } finally {
      setBusyId(null)
    }
  }

  function card(track: BeatCardTrack, key: string) {
    return (
      <BeatCard
        key={key}
        track={track}
        queue={tracks}
        isSaved={savedState(track)}
        busy={busyId === track.id || isRefreshing}
        feedback={feedbackById[track.id] ?? null}
        onSave={toggleSave}
        onAddToCart={addToCart}
      />
    )
  }

  if (layout === 'marquee' && tracks.length > 0) {
    return (
      // THREE copies, and the track translates by exactly one copy's width
      // (-33.3333%), which is what makes the loop seamless.
      //
      // Two copies with a -50% translate was the obvious version and it left a
      // visible gap: a home row holds eight 224px cards, so one copy is about
      // 1876px, and on any screen wider than that a single copy cannot fill the
      // viewport — the row visibly ran out before the next one arrived. Three
      // copies put roughly 5600px on the track, so there is always content
      // either side of the seam.
      <div className="marquee-mask beat-marquee">
        <div className="beat-marquee-track flex w-max gap-3">
          {[0, 1, 2].map((copy) =>
            tracks.map((track) => (
              <div
                key={`${copy}-${track.id}`}
                className="w-56 shrink-0"
                // Only the first copy is real. The others exist to fill the
                // loop, so they are hidden from assistive tech and removed from
                // the tab order — otherwise the row is announced three times
                // and takes three passes to tab through.
                {...(copy > 0 ? { 'aria-hidden': true, inert: true } : {})}
              >
                {card(track, `${copy}-${track.id}`)}
              </div>
            )),
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="card-grid gap-3" style={{ ["--card-min" as string]: "14rem" }}>
      {tracks.map((track) => card(track, track.id))}
    </div>
  )
}
