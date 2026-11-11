'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { errorMessage, sendJson } from '@/components/cart/cart-client'

/**
 * Respond to a connection request, or unblock someone.
 *
 * Every action is a named transition sent to the server, never a status the
 * client writes. The row disappears from the list on success because the page
 * re-reads from the database — nothing here mutates a local copy and hopes it
 * matches.
 */

export function ConnectionActions({
  connectionId,
  mode,
}: {
  connectionId: string
  mode: 'respond' | 'withdraw'
}) {
  const router = useRouter()
  const [isRefreshing, startTransition] = useTransition()
  const [pending, setPending] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function send(action: 'ACCEPT' | 'DECLINE' | 'WITHDRAW') {
    setError(null)
    setPending(action)
    try {
      await sendJson(`/api/connections/${connectionId}`, 'POST', { action })
      startTransition(() => router.refresh())
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setPending(null)
    }
  }

  const busy = pending !== null || isRefreshing

  return (
    <div className="flex shrink-0 flex-col items-end gap-1">
      <div className="flex gap-1.5">
        {mode === 'respond' ? (
          <>
            <button
              type="button"
              onClick={() => send('ACCEPT')}
              disabled={busy}
              className="rounded-[var(--radius-control)] px-3 py-1.5 text-xs font-semibold disabled:opacity-60"
              style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
            >
              {pending === 'ACCEPT' ? 'Accepting…' : 'Accept'}
            </button>
            <button
              type="button"
              onClick={() => send('DECLINE')}
              disabled={busy}
              className="rounded-[var(--radius-control)] border px-3 py-1.5 text-xs font-medium disabled:opacity-60"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
            >
              Decline
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={() => send('WITHDRAW')}
            disabled={busy}
            className="rounded-[var(--radius-control)] border px-3 py-1.5 text-xs font-medium disabled:opacity-60"
            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
          >
            {pending === 'WITHDRAW' ? 'Withdrawing…' : 'Withdraw'}
          </button>
        )}
      </div>
      {error ? (
        <p className="text-[11px]" role="alert" style={{ color: 'var(--color-danger-500)' }}>
          {error}
        </p>
      ) : null}
    </div>
  )
}

export function UnblockButton({ userId }: { userId: string }) {
  const router = useRouter()
  const [isRefreshing, startTransition] = useTransition()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function unblock() {
    setError(null)
    setPending(true)
    try {
      await sendJson(`/api/blocks?userId=${encodeURIComponent(userId)}`, 'DELETE')
      startTransition(() => router.refresh())
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="flex shrink-0 flex-col items-end gap-1">
      <button
        type="button"
        onClick={unblock}
        disabled={pending || isRefreshing}
        className="rounded-[var(--radius-control)] border px-3 py-1.5 text-xs font-medium disabled:opacity-60"
        style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
      >
        {pending ? 'Unblocking…' : 'Unblock'}
      </button>
      {error ? (
        <p className="text-[11px]" role="alert" style={{ color: 'var(--color-danger-500)' }}>
          {error}
        </p>
      ) : null}
    </div>
  )
}
