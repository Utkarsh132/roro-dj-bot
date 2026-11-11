'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Globe, Lock } from 'lucide-react'

function readCsrfCookie(): string {
  const match = document.cookie.match(/(?:^|;\s*)roro_csrf=([^;]*)/)
  return match ? decodeURIComponent(match[1]) : ''
}

/**
 * Public or private account.
 *
 * The copy is explicit about what does *not* change, because that is the part
 * people get wrong: going private hides posts and stories, and does nothing to
 * beats or services. A seller who expects private to hide their catalogue — or
 * who avoids private because they think it would — is a support conversation
 * either way, and the label is the cheapest place to prevent it.
 */
export function PrivacyToggle({ initial }: { initial: boolean }) {
  const router = useRouter()
  const [isPrivate, setIsPrivate] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function set(next: boolean) {
    setBusy(true)
    setError(null)
    const previous = isPrivate
    setIsPrivate(next)
    try {
      const response = await fetch('/api/profile/privacy', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-roro-csrf': readCsrfCookie() },
        body: JSON.stringify({ isPrivate: next }),
      })
      if (!response.ok) {
        setIsPrivate(previous)
        setError('Could not change that. Try again.')
        return
      }
      router.refresh()
    } catch {
      setIsPrivate(previous)
      setError('Could not reach the server.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => set(false)}
          disabled={busy}
          aria-pressed={!isPrivate}
          className="profile-action"
          style={
            !isPrivate
              ? { background: 'var(--accent)', borderColor: 'var(--accent)', color: 'var(--accent-contrast)' }
              : undefined
          }
        >
          <Globe className="size-4" />
          Public
        </button>
        <button
          type="button"
          onClick={() => set(true)}
          disabled={busy}
          aria-pressed={isPrivate}
          className="profile-action"
          style={
            isPrivate
              ? { background: 'var(--accent)', borderColor: 'var(--accent)', color: 'var(--accent-contrast)' }
              : undefined
          }
        >
          <Lock className="size-4" />
          Private
        </button>
      </div>

      <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
        {isPrivate
          ? 'Your posts and stories are visible only to people whose connection request you accepted. Messages from anyone else land in your requests tray instead of your inbox.'
          : 'Anyone can see your posts and stories, and anyone can message you.'}
      </p>
      <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
        Your beats and services stay visible to everyone either way — buyers can
        always find what you are selling.
      </p>

      {error && (
        <p className="text-xs" style={{ color: 'var(--color-danger-500)' }}>
          {error}
        </p>
      )}
    </div>
  )
}
