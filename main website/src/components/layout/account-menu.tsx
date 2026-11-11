'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { BarChart3, Bell, ChevronDown, Disc3, LayoutDashboard, Library, LogOut, MessageSquare, Music, Receipt, Settings, ShieldCheck, Upload, User, UserPlus, Wrench } from 'lucide-react'
import { notifyWebsiteSignOut } from '@/lib/auth-client-events'

/**
 * The account menu.
 *
 * Every entry is a route that exists — a menu is a promise about what the app
 * can do, so a link here that 404s is worse than no link at all.
 */

export interface AccountMenuProps {
  handle: string
  /** Resolved avatar URL, when the account has one. */
  avatarUrl?: string | null
  displayName: string
  canSell: boolean
  isStaff: boolean
  canReviewFeedback?: boolean
}

interface MenuItem {
  href: string
  label: string
  icon: React.ComponentType<{ className?: string }>
}

function readCsrfCookie(): string {
  const match = document.cookie.match(/(?:^|;\s*)roro_csrf=([^;]*)/)
  return match ? decodeURIComponent(match[1]) : ''
}

export function AccountMenu({ handle, displayName, avatarUrl, canSell, isStaff, canReviewFeedback = false }: AccountMenuProps) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const [signOutError, setSignOutError] = useState('')
  const containerRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  // Close on outside click and on Escape, restoring focus to the trigger so
  // keyboard users are not dropped at the top of the document.
  useEffect(() => {
    if (!open) return

    function onPointerDown(event: PointerEvent) {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false)
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setOpen(false)
        triggerRef.current?.focus()
      }
    }

    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  async function signOut() {
    setSigningOut(true)
    setSignOutError('')
    try {
      const response = await fetch('/api/auth/signout', {
        method: 'POST',
        headers: { 'x-roro-csrf': readCsrfCookie() },
      })
      if (!response.ok) throw new Error('Sign-out failed')
      notifyWebsiteSignOut()
      setOpen(false)
      router.replace('/')
      router.refresh()
    } catch {
      setSignOutError('Sign-out could not be confirmed. Please retry.')
    } finally {
      setSigningOut(false)
    }
  }

  const items: MenuItem[] = [
    { href: `/u/${handle}`, label: 'Your profile', icon: User },
    { href: '/app/library', label: 'Library', icon: Library },
    { href: '/app/projects', label: 'Projects', icon: Music },
    { href: '/app/orders', label: 'Orders', icon: Receipt },
    { href: '/app/connections', label: 'Connections', icon: UserPlus },
    { href: '/app/notifications', label: 'Notifications', icon: Bell },
    ...(canSell
      ? [
          { href: '/app/tracks', label: 'Your tracks', icon: Disc3 },
          { href: '/app/tracks/new', label: 'Upload a track', icon: Upload },
          { href: '/app/services/new', label: 'Offer a service', icon: Wrench },
          { href: '/app/dashboard', label: 'Dashboard', icon: LayoutDashboard },
          { href: '/app/dashboard/sales', label: 'Sales', icon: BarChart3 },
        ]
      : []),
    ...(isStaff ? [{ href: '/admin', label: 'Admin', icon: ShieldCheck }] : []),
    ...(canReviewFeedback ? [{ href: '/app/feedback', label: 'Feedback inbox', icon: MessageSquare }] : []),
    { href: '/app/settings', label: 'Settings', icon: Settings },
    { href: '/feedback', label: 'Feedback & ideas', icon: MessageSquare },
  ]

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Account menu for ${displayName}`}
        // A bare 32px circle of initials was too easy to miss — people could not
        // find their own profile. It now reads as a control: a larger avatar,
        // the name beside it where there is room, and a chevron so it is
        // visibly openable rather than merely clickable.
        className="account-trigger ml-1 flex items-center gap-2 rounded-[var(--radius-pill)] py-1 pr-2 pl-1"
      >
        <span className="account-avatar">
          {avatarUrl ? (
            // Asset URLs are signed and short-lived, which the next/image loader cannot cache.
            // eslint-disable-next-line @next/next/no-img-element
            <img src={avatarUrl} alt="" className="size-full rounded-full object-cover" />
          ) : (
            displayName.slice(0, 2).toUpperCase()
          )}
        </span>
        <span className="hidden max-w-20 truncate text-sm font-semibold xl:block 2xl:max-w-[9rem]">
          {displayName}
        </span>
        <ChevronDown
          className="hidden size-4 shrink-0 transition-transform xl:block"
          style={{ transform: open ? 'rotate(180deg)' : 'none' }}
          aria-hidden
        />
      </button>

      {open ? (
        <div
          role="menu"
          aria-label="Account"
          className="absolute right-0 z-50 mt-2 w-56 overflow-hidden rounded-[var(--radius-card)] border py-1"
          style={{
            backgroundColor: 'var(--surface-overlay)',
            borderColor: 'var(--border-subtle)',
            boxShadow: 'var(--shadow-overlay)',
          }}
        >
          <div className="border-b px-3 py-2" style={{ borderColor: 'var(--border-subtle)' }}>
            <p className="truncate text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
              {displayName}
            </p>
            <p className="truncate text-xs" style={{ color: 'var(--text-muted)' }}>
              @{handle}
            </p>
          </div>

          {items.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              role="menuitem"
              onClick={() => setOpen(false)}
              className="flex items-center gap-2.5 px-3 py-2 text-sm transition-colors hover:bg-[var(--surface-inset)]"
              style={{ color: 'var(--text-secondary)' }}
            >
              <item.icon className="size-4" />
              {item.label}
            </Link>
          ))}

          <div className="mt-1 border-t pt-1" style={{ borderColor: 'var(--border-subtle)' }}>
            {signOutError ? <p role="alert" className="px-3 py-2 text-xs" style={{ color: 'var(--color-danger-500)' }}>{signOutError}</p> : null}
            <button
              type="button"
              role="menuitem"
              onClick={signOut}
              disabled={signingOut}
              className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-sm transition-colors hover:bg-[var(--surface-inset)] disabled:opacity-60"
              style={{ color: 'var(--color-danger-500)' }}
            >
              <LogOut className="size-4" />
              {signingOut ? 'Signing out…' : 'Sign out'}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
