'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Flag, MoreHorizontal, ShieldOff } from 'lucide-react'
import { errorMessage, sendJson } from '@/components/cart/cart-client'

/**
 * Block and report, on somebody else's profile.
 *
 * Blocking is immediate and one-sided — it is a safety control, so it does not
 * wait on the other person and does not tell them. Reporting opens a short form
 * because a report with no reason is not actionable by whoever picks it up.
 */

const REASONS = [
  { value: 'HARASSMENT', label: 'Harassment or bullying' },
  { value: 'SPAM', label: 'Spam' },
  { value: 'IMPERSONATION', label: 'Pretending to be someone else' },
  { value: 'HATE_SPEECH', label: 'Hate speech' },
  { value: 'SEXUAL_CONTENT', label: 'Sexual content' },
  { value: 'COPYRIGHT', label: 'Copyright' },
  { value: 'FRAUD', label: 'Fraud or a scam' },
  { value: 'OFF_PLATFORM_PAYMENT', label: 'Asked to pay outside RORO' },
  { value: 'OTHER', label: 'Something else' },
] as const

export function SafetyMenu({
  userId,
  displayName,
  isBlocked,
  isSignedIn,
}: {
  userId: string
  displayName: string
  isBlocked: boolean
  isSignedIn: boolean
}) {
  const router = useRouter()
  const containerRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [reporting, setReporting] = useState(false)
  const [reason, setReason] = useState<string>('HARASSMENT')
  const [details, setDetails] = useState('')
  const [pending, setPending] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    function onPointerDown(event: PointerEvent) {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false)
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  if (!isSignedIn) return null

  async function toggleBlock() {
    setError(null)
    setPending(true)
    try {
      if (isBlocked) {
        await sendJson(`/api/blocks?userId=${encodeURIComponent(userId)}`, 'DELETE')
      } else {
        await sendJson('/api/blocks', 'POST', { targetUserId: userId, reason: null })
      }
      setOpen(false)
      router.refresh()
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setPending(false)
    }
  }

  async function submitReport() {
    setError(null)
    setPending(true)
    try {
      await sendJson('/api/reports', 'POST', {
        subject: 'USER',
        subjectId: userId,
        reason,
        details: details.trim() || null,
      })
      setReporting(false)
      setOpen(false)
      // Deliberately does not say what will happen next: the outcome is a
      // moderator's call, and promising an action here would be a guess.
      setMessage('Report sent. Our moderators will take a look.')
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setPending(false)
    }
  }

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`More options for ${displayName}`}
        className="rounded-[var(--radius-control)] border p-2"
        style={{ borderColor: 'var(--border-strong)', color: 'var(--text-secondary)' }}
      >
        <MoreHorizontal className="size-4" />
      </button>

      {message ? (
        <p className="absolute top-full right-0 mt-2 w-56 text-xs" role="status" style={{ color: 'var(--color-success-500)' }}>
          {message}
        </p>
      ) : null}

      {open ? (
        <div
          role="menu"
          className="absolute right-0 z-50 mt-2 w-72 rounded-[var(--radius-card)] border p-1"
          style={{
            backgroundColor: 'var(--surface-overlay)',
            borderColor: 'var(--border-subtle)',
            boxShadow: 'var(--shadow-overlay)',
          }}
        >
          {reporting ? (
            <div className="p-3">
              <p className="mb-2 text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
                Report {displayName}
              </p>

              <label htmlFor="report-reason" className="visually-hidden">
                Reason
              </label>
              <select
                id="report-reason"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                className="mb-2 w-full rounded-[var(--radius-control)] border px-2 py-1.5 text-xs"
                style={{
                  borderColor: 'var(--border-subtle)',
                  backgroundColor: 'var(--surface-base)',
                  color: 'var(--text-primary)',
                }}
              >
                {REASONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>

              <label htmlFor="report-details" className="visually-hidden">
                What happened
              </label>
              <textarea
                id="report-details"
                value={details}
                onChange={(event) => setDetails(event.target.value.slice(0, 1000))}
                rows={3}
                placeholder="What happened? Optional, but it helps."
                className="mb-2 w-full resize-none rounded-[var(--radius-control)] border px-2 py-1.5 text-xs"
                style={{
                  borderColor: 'var(--border-subtle)',
                  backgroundColor: 'var(--surface-base)',
                  color: 'var(--text-primary)',
                }}
              />

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setReporting(false)}
                  className="rounded-[var(--radius-control)] px-3 py-1.5 text-xs"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={submitReport}
                  disabled={pending}
                  className="rounded-[var(--radius-control)] px-3 py-1.5 text-xs font-semibold disabled:opacity-60"
                  style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
                >
                  {pending ? 'Sending…' : 'Send report'}
                </button>
              </div>
            </div>
          ) : (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => setReporting(true)}
                className="flex w-full items-center gap-2.5 rounded-[var(--radius-control)] px-3 py-2 text-left text-sm hover:bg-[var(--surface-inset)]"
                style={{ color: 'var(--text-secondary)' }}
              >
                <Flag className="size-4" />
                Report this account
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={toggleBlock}
                disabled={pending}
                className="flex w-full items-center gap-2.5 rounded-[var(--radius-control)] px-3 py-2 text-left text-sm hover:bg-[var(--surface-inset)] disabled:opacity-60"
                style={{ color: 'var(--color-danger-500)' }}
              >
                <ShieldOff className="size-4" />
                {isBlocked ? `Unblock ${displayName}` : `Block ${displayName}`}
              </button>
              <p className="px-3 py-2 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Blocking removes follows both ways and puts them out of reach. They are not told.
              </p>
            </>
          )}

          {error ? (
            <p className="px-3 pb-2 text-xs" role="alert" style={{ color: 'var(--color-danger-500)' }}>
              {error}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
