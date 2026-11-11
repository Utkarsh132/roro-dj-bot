'use client'

import { useState } from 'react'
import { LogOut } from 'lucide-react'
import { notifyWebsiteSignOut } from '@/lib/auth-client-events'

function readCsrfCookie(): string {
  const match = document.cookie.match(/(?:^|;\s*)roro_csrf=([^;]*)/)
  return match ? decodeURIComponent(match[1]) : ''
}

/**
 * Sign out, from your own profile.
 *
 * Logging out was reachable only inside the account-menu dropdown in the
 * header — two taps, behind a control that is easy to miss on a phone where
 * the bar is crowded. Your profile is one tap from the bottom bar and is where
 * people look for their own account controls, so it belongs here too.
 *
 * Deliberately a second entry point rather than a move: the header menu is
 * where a desktop user expects it, and removing it to avoid duplication would
 * make the desktop case worse to fix the phone one.
 */
export function SignOutButton() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function signOut() {
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/auth/signout', {
        method: 'POST',
        headers: { 'x-roro-csrf': readCsrfCookie() },
      })
      if (!response.ok) throw new Error('Sign-out failed')
      notifyWebsiteSignOut()
      // Full navigation rather than router.push: every server component on the
      // next page has to be re-rendered without the session, and a client-side
      // transition can serve them from the router cache still signed in.
      window.location.href = '/'
    } catch {
      setError('Sign-out could not be confirmed. Please retry.')
      setBusy(false)
    }
  }

  return (
    <><button
      type="button"
      onClick={signOut}
      disabled={busy}
      className="profile-action"
    >
      <LogOut className="size-4" />
      {busy ? 'Signing out…' : 'Log out'}
    </button>{error ? <p role="alert" className="text-xs" style={{ color: 'var(--color-danger-500)' }}>{error}</p> : null}</>
  )
}
