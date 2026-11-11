'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'

/**
 * Active sessions, with per-session revocation.
 *
 * Sessions are server-side rows, so revoking one takes effect on that session's
 * very next request rather than at token expiry.
 */

export interface SessionSummary {
  id: string
  userAgent: string | null
  createdAt: string
  lastUsedAt: string
}

function readCsrfCookie(): string {
  const match = document.cookie.match(/(?:^|;\s*)roro_csrf=([^;]*)/)
  return match ? decodeURIComponent(match[1]) : ''
}

/** A recognisable label without pretending to do real UA parsing. */
function describe(userAgent: string | null): string {
  if (!userAgent) return 'Unknown device'
  if (/iPhone|iPad/i.test(userAgent)) return 'iOS device'
  if (/Android/i.test(userAgent)) return 'Android device'
  if (/Macintosh/i.test(userAgent)) return 'Mac'
  if (/Windows/i.test(userAgent)) return 'Windows PC'
  if (/Linux/i.test(userAgent)) return 'Linux'
  return 'Browser session'
}

export function SessionList({ sessions }: { sessions: SessionSummary[] }) {
  const router = useRouter()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function revoke(id: string) {
    setBusy(id)
    setError(null)
    try {
      const response = await fetch(`/api/sessions/${id}`, {
        method: 'DELETE',
        headers: { 'x-roro-csrf': readCsrfCookie() },
      })
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: { message?: string } }
        setError(body.error?.message ?? 'Could not sign that session out.')
        return
      }
      router.refresh()
    } catch {
      setError('Could not reach the server.')
    } finally {
      setBusy(null)
    }
  }

  if (sessions.length === 0) {
    return (
      <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
        No active sessions.
      </p>
    )
  }

  return (
    <>
      {error ? (
        <p className="mb-3 text-xs" style={{ color: 'var(--color-danger-500)' }} role="alert">
          {error}
        </p>
      ) : null}
      <ul className="flex flex-col">
        {sessions.map((session) => (
          <li
            key={session.id}
            className="flex items-center justify-between gap-3 border-t py-2 first:border-t-0"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <span className="min-w-0">
              <span className="block text-sm" style={{ color: 'var(--text-primary)' }}>
                {describe(session.userAgent)}
              </span>
              <span className="block text-xs" style={{ color: 'var(--text-muted)' }}>
                Last used {new Date(session.lastUsedAt).toLocaleString('en-GB')}
              </span>
            </span>
            <button
              type="button"
              onClick={() => revoke(session.id)}
              disabled={busy === session.id}
              className="shrink-0 rounded-[var(--radius-control)] border px-3 py-1.5 text-xs font-medium disabled:opacity-60"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--color-danger-500)' }}
            >
              {busy === session.id ? 'Signing out…' : 'Sign out'}
            </button>
          </li>
        ))}
      </ul>
    </>
  )
}
