'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState, useTransition } from 'react'
import { Check, CheckCheck } from 'lucide-react'
import { sendJson } from '@/components/cart/cart-client'

/**
 * Mark-read controls.
 *
 * Both call the notification routes that already exist, which carry the CSRF
 * pair and scope the write to the actor's own rows inside the service. After a
 * success the server component re-renders, so the counts on screen are the
 * counts in the database rather than a local decrement.
 */

export function MarkReadButton({ notificationId }: { notificationId: string }) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)

  return (
    <span className="inline-flex flex-col items-end gap-1">
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            setError(null)
            try {
              await sendJson('/api/notifications/read', 'POST', { notificationId })
              router.refresh()
            } catch (cause) {
              setError(cause instanceof Error ? cause.message : 'That did not work.')
            }
          })
        }
        className="inline-flex items-center gap-1 text-[11px] font-semibold disabled:opacity-50"
        style={{ color: 'var(--accent)' }}
      >
        <Check aria-hidden="true" className="size-3" />
        Mark read
      </button>
      {error ? (
        <span role="alert" className="text-[11px]" style={{ color: 'var(--color-danger-600)' }}>
          {error}
        </span>
      ) : null}
    </span>
  )
}

export function MarkAllReadButton({ group, count }: { group?: string; count: number }) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)

  return (
    <span className="inline-flex flex-col items-start gap-1">
      <button
        type="button"
        disabled={pending || count === 0}
        onClick={() =>
          startTransition(async () => {
            setError(null)
            try {
              await sendJson('/api/notifications/read-all', 'POST', group ? { group } : {})
              router.refresh()
            } catch (cause) {
              setError(cause instanceof Error ? cause.message : 'That did not work.')
            }
          })
        }
        className="inline-flex h-9 items-center gap-1.5 rounded-[var(--radius-control)] border px-3 text-xs font-semibold disabled:opacity-50"
        style={{ borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
      >
        <CheckCheck aria-hidden="true" className="size-3.5" />
        {group ? `Mark ${count} read in this group` : `Mark all ${count} read`}
      </button>
      {error ? (
        <span role="alert" className="text-[11px]" style={{ color: 'var(--color-danger-600)' }}>
          {error}
        </span>
      ) : null}
    </span>
  )
}

/**
 * Marks everything read once the page has actually been looked at.
 *
 * Before this, opening /app/notifications did nothing to the unread state —
 * the page rendered the list and waited for you to press "Mark read" on each
 * row. So the bell kept its badge after you had plainly read them, which reads
 * as the count being broken rather than as the product waiting for a click.
 *
 * Three details that matter:
 *
 * - **It runs after paint, not during render.** The list is rendered from the
 *   server's data first, so the unread rows still arrive highlighted and you
 *   can see which ones were new. They settle to read on the refresh.
 * - **It fires once.** `done` latches before the request, and the effect's
 *   guard is `unreadCount`, which the refresh drives to zero — so a failed
 *   request cannot turn into a retry loop against the API.
 * - **It is silent on failure.** The explicit buttons are still there and
 *   still report errors; a background tidy-up that shouts at you about a
 *   network blip would be worse than one that quietly did not happen.
 */
export function MarkReadOnView({ unreadCount }: { unreadCount: number }) {
  const router = useRouter()
  const done = useRef(false)

  useEffect(() => {
    if (unreadCount === 0 || done.current) return
    done.current = true

    void (async () => {
      try {
        await sendJson('/api/notifications/read-all', 'POST', {})
        router.refresh()
      } catch {
        // Deliberately silent — see above.
      }
    })()
  }, [unreadCount, router])

  return null
}
