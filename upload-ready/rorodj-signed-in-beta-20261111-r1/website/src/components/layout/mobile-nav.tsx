'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Menu, Search, X } from 'lucide-react'

/**
 * Navigation for phones.
 *
 * The bar hides the entire primary nav below `md` and the search field below
 * `lg`, with nothing standing in for them — so on a phone Discover, Explore,
 * Beats, Lyric lab, Services, Feed and search were simply unreachable. The
 * links were not broken; they were not rendered at all, which is why tapping
 * around the header appeared to do nothing.
 *
 * This is the replacement: a drawer off the left edge, the pattern people
 * already know from the large social apps. It carries exactly what the desktop
 * bar carries and nothing invented, so the two stay in step.
 *
 * Behaviour that matters on a touch device:
 *  - The trigger is 44x44 CSS pixels. Below roughly that, taps land beside the
 *    control rather than on it, which reads to the user as a dead button.
 *  - Body scroll is locked while open, or the page behind scrolls under the
 *    drawer and the drawer appears to drift.
 *  - Navigating closes it. Next keeps this component mounted across a client
 *    transition, so without that the drawer stays open on top of the new page.
 *  - Escape closes and returns focus to the trigger; focus is moved into the
 *    panel on open and kept inside it while open, so a keyboard or screen
 *    reader user is not left tabbing through the page behind an open overlay.
 */

export interface MobileNavLink {
  href: string
  label: string
}

export interface MobileNavProps {
  links: MobileNavLink[]
  /** Rendered inside the drawer: language switcher. */
  controls?: ReactNode
  signedIn: boolean
  labels: {
    primary: string
    openMenu: string
    closeMenu: string
    menu: string
    search: string
    searchPlaceholder: string
    signIn: string
    join: string
  }
}

export function MobileNav({ links, controls, signedIn, labels }: MobileNavProps) {
  const [open, setOpen] = useState(false)
  const pathname = usePathname()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const panelId = useId()

  useEffect(() => {
    if (!open) return

    const { body } = document
    const previousOverflow = body.style.overflow
    body.style.overflow = 'hidden'

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setOpen(false)
        triggerRef.current?.focus()
        return
      }
      if (event.key !== 'Tab') return

      // Keep focus inside the panel. An overlay that lets focus wander behind
      // it is worse than no overlay for anyone not using a pointer.
      const focusables = panelRef.current?.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input, select, textarea, [tabindex]:not([tabindex="-1"])',
      )
      if (!focusables || focusables.length === 0) return
      const first = focusables[0]
      const last = focusables[focusables.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', onKeyDown)
    // Move focus in on the next frame: the panel is not laid out yet on the
    // tick that sets `open`, and focusing a zero-size element does nothing.
    const raf = requestAnimationFrame(() => {
      panelRef.current?.querySelector<HTMLElement>('a[href], button')?.focus()
    })

    return () => {
      document.removeEventListener('keydown', onKeyDown)
      cancelAnimationFrame(raf)
      body.style.overflow = previousOverflow
    }
  }, [open])

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen(true)}
        aria-label={labels.openMenu}
        aria-expanded={open}
        aria-controls={panelId}
        // 44px minimum: the smallest target that is reliably hittable with a
        // thumb. md:hidden because the desktop bar already shows these links.
        className="-ml-1 flex size-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] md:hidden"
        style={{ color: 'var(--text-primary)' }}
      >
        <Menu className="size-6" />
      </button>

      {open && (
        <div className="fixed inset-0 z-50 md:hidden">
          {/* Backdrop. A button rather than a div so it is reachable and
              announced, instead of being a silently clickable region. */}
          <button
            type="button"
            aria-label={labels.closeMenu}
            onClick={() => setOpen(false)}
            className="absolute inset-0 h-full w-full"
            style={{ backgroundColor: 'rgb(0 0 0 / 0.55)' }}
          />

          <div
            ref={panelRef}
            id={panelId}
            role="dialog"
            aria-modal="true"
            aria-label={labels.menu}
            className="mobile-drawer absolute inset-y-0 left-0 flex w-[86%] max-w-[22rem] flex-col overflow-y-auto"
            // --surface-overlay, not --surface or --background: neither of
            // those tokens exists in globals.css, so both fallbacks resolved to
            // nothing and the panel rendered fully transparent — the links were
            // drawn straight over the page beneath. A shadow separates it from
            // the content even where the two tones are close, which they are in
            // the light theme.
            style={{
              backgroundColor: 'var(--surface-overlay)',
              borderRight: '1px solid var(--border-subtle)',
              boxShadow: '0 0 40px rgb(0 0 0 / 0.28)',
            }}
          >
            <div
              className="flex items-center justify-between px-4 py-3"
              style={{ borderBottom: '1px solid var(--border-subtle)' }}
            >
              <span
                className="font-mono text-[11px] tracking-[0.18em] uppercase"
                style={{ color: 'color-mix(in oklab, var(--accent) 55%, var(--text-muted))' }}
              >
                {labels.menu}
              </span>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label={labels.closeMenu}
                className="flex size-11 items-center justify-center rounded-[var(--radius-control)]"
                style={{ color: 'var(--text-secondary)' }}
              >
                <X className="size-5" />
              </button>
            </div>

            {/* Search first: on a phone it is usually faster than scanning a
                list, and it is otherwise hidden entirely below lg. */}
            <form action="/search" className="px-4 pt-4" role="search">
              <label htmlFor="mobile-nav-search" className="visually-hidden">
                {labels.search}
              </label>
              <div className="relative">
                <Search
                  className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2"
                  style={{ color: 'var(--accent)' }}
                />
                <input
                  id="mobile-nav-search"
                  name="q"
                  type="search"
                  placeholder={labels.searchPlaceholder}
                  className="nav-search-field w-full rounded-[var(--radius-pill)] border py-3 pr-3 pl-9 text-base outline-none"
                  style={{ color: 'var(--text-primary)' }}
                />
              </div>
            </form>

            <nav className="flex flex-col px-2 py-3" aria-label={labels.primary}>
              {links.map((link) => {
                const active =
                  link.href === '/' ? pathname === '/' : pathname.startsWith(link.href)
                return (
                  <Link
                    key={link.href}
                    href={link.href}
                    aria-current={active ? 'page' : undefined}
                    // Closed here rather than in an effect on `pathname`.
                    // Setting state synchronously in an effect triggers a
                    // cascading render, and the click is the real event —
                    // the route change is only its consequence.
                    onClick={() => setOpen(false)}
                    // py-3 gives a ~48px row. Comfortable for a thumb, and it
                    // matches how the social apps space their drawer rows.
                    className="font-nav rounded-[var(--radius-control)] px-3 py-3 text-[1.05rem] font-semibold"
                    style={{
                      color: active ? 'var(--accent)' : 'var(--text-primary)',
                      backgroundColor: active
                        ? 'color-mix(in oklab, var(--accent) 12%, transparent)'
                        : 'transparent',
                    }}
                  >
                    {link.label}
                  </Link>
                )
              })}
            </nav>

            <div className="mt-auto flex flex-col gap-3 px-4 pt-4 pb-6">
              {!signedIn && (
                <div className="flex flex-col gap-2">
                  <Link
                    href="/signup"
                    onClick={() => setOpen(false)}
                    className="font-nav rounded-[var(--radius-control)] px-4 py-3 text-center text-[1rem] font-bold"
                    style={{
                      backgroundColor: 'var(--accent)',
                      color: 'var(--accent-contrast)',
                    }}
                  >
                    {labels.join}
                  </Link>
                  {/* Also hidden below sm in the bar, so signing in was
                      unreachable on a phone unless you knew the URL. */}
                  <Link
                    href="/signin"
                    onClick={() => setOpen(false)}
                    className="font-nav rounded-[var(--radius-control)] px-4 py-3 text-center text-[1rem] font-semibold"
                    style={{
                      color: 'var(--text-secondary)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    {labels.signIn}
                  </Link>
                </div>
              )}

              {controls && (
                <div
                  className="flex items-center gap-2 pt-1"
                  style={{ borderTop: '1px solid var(--border-subtle)' }}
                >
                  {controls}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  )
}
