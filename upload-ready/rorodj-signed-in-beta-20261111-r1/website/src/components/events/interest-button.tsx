'use client'

import { useState, useTransition } from 'react'
import Link from 'next/link'
import { Check, Users } from 'lucide-react'
import { toggleInterestAction } from '@/app/actions/events'

/**
 * "I'm going."
 *
 * Deliberately not an RSVP and not a ticket — RORO does not sell entry and is
 * not telling a promoter how many people to expect. It is a bookmark with a
 * public count, which is the most it can honestly claim to be.
 *
 * The count moves optimistically and is reconciled with whatever the server
 * returns. If the call fails the previous state is put back, because a button
 * that shows "going" while the server disagrees is worse than one that
 * visibly did not work.
 */
export function InterestButton({
  eventId,
  initialInterested,
  initialCount,
  signedIn,
}: {
  eventId: string
  initialInterested: boolean
  initialCount: number
  signedIn: boolean
}) {
  const [interested, setInterested] = useState(initialInterested)
  const [count, setCount] = useState(initialCount)
  const [pending, startTransition] = useTransition()

  if (!signedIn) {
    return (
      <Link
        href="/signin"
        className="inline-flex items-center gap-2 rounded-[var(--radius-pill)] border px-5 py-2.5 text-sm font-semibold"
        style={{ borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
      >
        <Users className="size-4" aria-hidden />
        Sign in to mark interest
      </Link>
    )
  }

  function onClick() {
    const previous = { interested, count }
    setInterested(!interested)
    setCount(count + (interested ? -1 : 1))

    startTransition(async () => {
      try {
        const result = await toggleInterestAction(eventId)
        setInterested(result.interested)
        setCount(result.interestCount)
      } catch {
        setInterested(previous.interested)
        setCount(previous.count)
      }
    })
  }

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={pending}
      aria-pressed={interested}
      className="inline-flex items-center gap-2 rounded-[var(--radius-pill)] border px-5 py-2.5 text-sm font-semibold transition-colors disabled:opacity-60"
      style={{
        borderColor: interested ? 'var(--accent)' : 'var(--border-strong)',
        backgroundColor: interested ? 'color-mix(in oklab, var(--accent) 14%, transparent)' : 'transparent',
        color: interested ? 'var(--accent)' : 'var(--text-primary)',
      }}
    >
      {interested ? <Check className="size-4" aria-hidden /> : <Users className="size-4" aria-hidden />}
      {interested ? "You're going" : "I'm going"}
      <span className="tabular-nums opacity-70">{count}</span>
    </button>
  )
}
