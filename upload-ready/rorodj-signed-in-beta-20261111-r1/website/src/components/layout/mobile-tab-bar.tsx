'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { CalendarDays, Compass, Disc3, Home, Search, Sparkles, UserRound } from 'lucide-react'

/**
 * Bottom tab bar for phones.
 *
 * The pattern Instagram and Facebook both settled on, for a physical reason:
 * on a phone held one-handed, the top of the screen is the hardest place to
 * reach and the bottom is the easiest. Navigation that lives only in a header
 * — or behind a hamburger, which costs a tap before you can even see the
 * options — is navigation most people will not use.
 *
 * Five destinations, no more. A sixth makes each target narrower than a
 * thumb, and the drawer still carries the full list for everything that does
 * not earn a permanent slot.
 *
 * Labels are kept under the icons rather than dropped. Icon-only bars test
 * badly for anyone who does not already know the product, and RORO's
 * vocabulary — Lyric lab, Beats — is not guessable from a glyph.
 */

export interface MobileTabBarProps {
  /** Your own profile when signed in, the sign-in page when not. */
  profileHref: string
  profileLabel: string
  /**
   * The feed when signed in, the landing page when not.
   *
   * Someone with an account has already been convinced; sending them back to
   * the pitch is what makes a product feel like a brochure. A stranger needs
   * the opposite — the landing page is the only thing that explains what this
   * is.
   */
  homeHref: string
  /**
   * Tab labels, resolved by the server.
   *
   * This is a client component, so it cannot read the locale cookie itself.
   * The labels used to be English literals here, which is why the bottom bar
   * stayed in English on a German phone while everything above it translated.
   */
  labels: {
    home: string
    explore: string
    beats: string
    lyrics: string
    events: string
    search: string
  }
}

export function MobileTabBar({
  profileHref,
  profileLabel,
  homeHref,
  labels,
}: MobileTabBarProps) {
  const pathname = usePathname()

  // Five, in the order the equivalent apps use: home, discovery, search, the
  // social surface, then you. This is the only navigation on a phone now — the
  // drawer is gone, because two competing mobile navigations is worse than
  // either one alone.
  // Seven, not five. Five is the usual ceiling because each target has to stay
  // thumb-sized, but at 390px seven still leaves ~55px each — past the 44px
  // floor — and Beats, Lyric lab and Events are what this product is for.
  // Leaving them out to respect a convention borrowed from a photo app would
  // hide the marketplace behind a menu.
  //
  // Events earns a slot because it is otherwise unreachable on a phone: it was
  // added to the desktop nav and to the footer, and neither is navigation a
  // thumb finds. A destination with no route to it may as well not ship.
  const TABS = [
    { href: homeHref, label: labels.home, Icon: Home, exact: homeHref === '/' },
    { href: '/explore', label: labels.explore, Icon: Compass },
    { href: '/beats', label: labels.beats, Icon: Disc3 },
    { href: '/lyrics', label: labels.lyrics, Icon: Sparkles },
    { href: '/events', label: labels.events, Icon: CalendarDays },
    { href: '/search', label: labels.search, Icon: Search },
    { href: profileHref, label: profileLabel, Icon: UserRound },
  ] as const

  return (
    <nav
      aria-label="Primary"
      className="fixed inset-x-0 bottom-0 z-40 md:hidden"
      style={{
        backgroundColor: 'var(--surface-overlay)',
        borderTop: '1px solid var(--border-subtle)',
        // Clears the home indicator on modern iPhones. Without it the last row
        // of icons sits under the system gesture bar and taps land on the OS.
        paddingBottom: 'env(safe-area-inset-bottom, 0px)',
      }}
    >
      <ul className="flex items-stretch justify-around">
        {TABS.map(({ href, label, Icon, ...rest }) => {
          const exact = 'exact' in rest && rest.exact
          const active = exact ? pathname === href : pathname.startsWith(href)
          return (
            <li key={href} className="flex-1">
              <Link
                href={href}
                aria-current={active ? 'page' : undefined}
                // min-h-14 keeps every target comfortably past the 44px floor
                // even before the safe-area padding is added.
                className="flex min-h-14 flex-col items-center justify-center gap-0.5 px-0.5 py-1.5"
                style={{ color: active ? 'var(--accent)' : 'var(--text-secondary)' }}
              >
                <Icon className="size-[1.15rem]" strokeWidth={active ? 2.4 : 1.9} />
                <span className="max-w-full truncate text-[9px] leading-none font-semibold">{label}</span>
              </Link>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}
