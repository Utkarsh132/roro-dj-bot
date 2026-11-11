import Link from 'next/link'
import { Bell, CalendarDays, Compass, Disc3, Library, MessageSquare, Newspaper, Search, ShoppingCart, Sparkles, Wrench } from 'lucide-react'
import { canSell, getCurrentUser, isStaff } from '@/lib/auth'
import { db } from '@/lib/db'
import { AccountMenu } from './account-menu'
import { MobileTabBar } from './mobile-tab-bar'
import { resolveAssetUrl } from '@/lib/asset-url'
import { MaskedWordmark, TextWordmark } from './wordmark'
import { logoExists } from './logo-present'
import { LanguageSwitcher } from './language-switcher'
import { getDictionary, getLocale } from '@/lib/i18n/server'
import { canReviewFeedback } from '@/server/services/feedback-service'
import { NavigationTooltipLink as NavLink, NavigationTooltipIconLink as IconLink } from './navigation-tooltip-link'

/**
 * Primary navigation.
 *
 * A server component, so the badge counts are real values from the database
 * rather than placeholders that animate in later. Counts render only when a
 * user is signed in — a "0" beside a bell for a signed-out visitor implies an
 * inbox they do not have.
 *
 * The ticker strip above the bar is the one piece of pure atmosphere: it carries
 * live catalogue counts, so even the decoration is telling the truth.
 */
export async function TopNav() {
  const user = await getCurrentUser()
  const hasLogo = await logoExists()
  const [locale, t] = await Promise.all([getLocale(), getDictionary()])

  // Resolve the signed-in user's avatar for the account menu.
  const avatarUrl = user
    ? await db.profile
        .findUnique({ where: { userId: user.id }, select: { avatarAssetId: true } })
        .then((profile) => (profile?.avatarAssetId ? resolveAssetUrl(profile.avatarAssetId) : null))
    : null

  const [counts, catalogue] = await Promise.all([
    user
      ? Promise.all([
          db.notification.count({ where: { userId: user.id, readAt: null } }),
          db.conversationMember.aggregate({
            where: { userId: user.id, isArchived: false },
            _sum: { unreadCount: true },
          }),
          db.cartItem.count({ where: { cart: { userId: user.id } } }),
          // Connection requests are a decision someone is waiting on, so they
          // count toward the bell rather than sitting silently on their own page.
          db.connection.count({ where: { addresseeId: user.id, status: 'PENDING' } }),
        ])
      : Promise.resolve(null),
    Promise.all([
      db.track.count({ where: { status: 'PUBLISHED' } }),
      db.user.count({ where: { role: { in: ['PRODUCER', 'BOTH'] }, deletedAt: null } }),
      db.service.count({ where: { status: 'ACTIVE' } }),
    ]),
  ])

  const unreadNotifications = counts?.[0] ?? 0
  const unreadMessages = counts?.[1]._sum.unreadCount ?? 0
  const cartItems = counts?.[2] ?? 0
  const pendingConnections = counts?.[3] ?? 0
  const [trackTotal, producerTotal, serviceTotal] = catalogue

  const ticker = [
    `${trackTotal} beats`,
    'rights on record',
    `${producerTotal} producers`,
    'stems + splits',
    `${serviceTotal} services`,
    'terms frozen at purchase',
    'splits that total 100%',
    'techno',
    'neo-soul',
    'drill',
  ]

  // One list, rendered twice: the bar on desktop and the drawer on a phone.
  // Two hand-maintained copies would drift the first time a link is added.
  // Signed in, home is your feed; signed out, it is the landing page. The
  // wordmark and the Home tab both use it, so the two cannot disagree about
  // where "home" is.
  const homeHref = user ? '/feed' : '/'

  const primaryLinks = [
    { href: '/explore', label: t.nav.explore, Icon: Compass },
    { href: '/beats', label: t.nav.beats, Icon: Disc3 },
    { href: '/lyrics', label: t.nav.lyricLab, Icon: Sparkles },
    { href: '/services', label: t.nav.services, Icon: Wrench },
    { href: '/events', label: t.nav.events, Icon: CalendarDays },
    { href: '/feed', label: t.nav.feed, Icon: Newspaper },
  ]

  return (
    <header className="sticky top-0 z-40">
      <MobileTabBar
        profileHref={user ? `/u/${user.handle}` : '/signin'}
        profileLabel={user ? t.nav.you : t.nav.signIn}
        homeHref={homeHref}
        labels={{
          home: t.nav.homeTab,
          explore: t.nav.explore,
          beats: t.nav.beats,
          lyrics: t.nav.lyricLab,
          events: t.nav.events,
          search: t.nav.searchTab,
        }}
      />
      {/* Ticker. Duplicated once so the -50% translate loops seamlessly. */}
      <div
        className="marquee-mask border-b py-1.5"
        style={{
          borderColor: 'var(--border-subtle)',
          backgroundColor: 'var(--surface-sunken)',
        }}
        aria-hidden
      >
        <div className="marquee-track gap-5">
          {[...ticker, ...ticker].map((word, index) => (
            <span
              key={`${word}-${index}`}
              className="font-nav text-[10px] font-semibold tracking-[0.26em] whitespace-nowrap uppercase"
              style={{
                color:
                  index % 5 === 0
                    ? 'var(--accent)'
                    : 'color-mix(in oklab, var(--secondary) 45%, var(--text-muted))',
              }}
            >
              {word}
              <span className="ml-5 opacity-40">/</span>
            </span>
          ))}
        </div>
      </div>

      <div
        className="nav-bar relative border-b"
        style={{ backgroundColor: 'color-mix(in oklab, var(--surface-base) 96%, transparent)' }}
      >
        <div className="shell-wide flex min-h-[4.5rem] flex-wrap items-center gap-x-3 gap-y-2 py-2 lg:h-[4.5rem] lg:flex-nowrap lg:py-0 2xl:gap-x-4">
          <Link
            href={homeHref}
            className="group shrink-0 leading-none"
            aria-label={t.nav.home}
          >
            {/* The supplied logo when it is present, the type-set mark
                otherwise — checked on the server so a missing file never
                renders as an invisible masked box. */}
            {hasLogo ? (
              <>
                {/* Deliberately just the mark and a slow sway.
                    The header renders this at 36px tall, and melting, fire,
                    rain and smoke are simply not legible at that size — they
                    pile into noise. Effects that need room belong somewhere
                    that has room, not in a nav bar. */}
                <span className="logo-idle inline-block">
                  <MaskedWordmark className="h-9 w-auto" />
                </span>
                <span
                  className="font-nav mt-1 block text-[9px] font-semibold tracking-[0.34em] uppercase opacity-75 transition-opacity group-hover:opacity-100"
                  style={{ color: 'var(--text-muted)' }}
                >
                  music
                </span>
              </>
            ) : (
              <TextWordmark />
            )}
          </Link>

          <span
            className="hidden h-8 w-px shrink-0 lg:block"
            style={{ backgroundColor: 'var(--border-subtle)' }}
            aria-hidden
          />

          {/* Keep navigation compact so search has room. Each icon retains an
              accessible name and a label on hover or keyboard focus. */}
          <nav className="order-last hidden w-full shrink-0 items-center justify-center gap-1 md:flex lg:order-none lg:w-auto" aria-label={t.nav.primary}>
            {primaryLinks.map(({ href, label, Icon }) => (
              <NavLink key={href} href={href} label={label}>
                <Icon className="size-[1.35rem]" strokeWidth={1.9} aria-hidden="true" />
              </NavLink>
            ))}
          </nav>

          <form
            action="/search"
            className={`ml-auto hidden min-w-60 max-w-xl flex-1 ${user ? 'xl:block' : '2xl:block'}`}
          >
            <label htmlFor="nav-search" className="visually-hidden">
              {t.nav.search}
            </label>
            <div className="relative">
              <Search
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2"
                style={{ color: 'var(--accent)' }}
              />
              <input
                id="nav-search"
                name="q"
                type="search"
                placeholder={t.nav.searchPlaceholder}
                className="nav-search-field w-full rounded-[var(--radius-pill)] border py-2 pr-3 pl-9 text-sm outline-none"
                style={{ color: 'var(--text-primary)' }}
              />
            </div>
          </form>

          <span className={`ml-auto hidden shrink-0 md:inline-flex ${user ? 'xl:hidden' : '2xl:hidden'}`}>
            <IconLink href="/search" label={t.nav.search}>
              <Search className="size-5" aria-hidden="true" />
            </IconLink>
          </span>

          <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-1.5 md:ml-0">
            {/* Desktop only. On a phone this bar has room for the logo,
                notifications, messages and you — a sixth and seventh icon is
                what makes the row look crammed rather than arranged. Both are
                in the account menu, and Explore/Search are in the bottom bar. */}
            <span className="hidden md:inline-flex">
              <IconLink href="/app/library" label={t.nav.library}>
                <Library className="size-5" />
              </IconLink>
            </span>
            <IconLink
              href="/app/notifications"
              label={t.nav.notifications}
              count={unreadNotifications + pendingConnections}
            >
              <Bell className="size-5" />
            </IconLink>
            <IconLink href="/app/messages" label={t.nav.messages} count={unreadMessages}>
              <MessageSquare className="size-5" />
            </IconLink>
            <span className="hidden md:inline-flex">
              <IconLink href="/cart" label={t.nav.cart} count={cartItems}>
                <ShoppingCart className="size-5" />
              </IconLink>
            </span>

            {/* Language remains available in the footer on narrow screens. */}
            <span className="mx-1 hidden items-center gap-1.5 md:flex">
              <LanguageSwitcher locale={locale} label={t.nav.language} />

            </span>

            {user ? (
              <AccountMenu
                avatarUrl={avatarUrl}
                handle={user.handle}
                displayName={user.displayName}
                canSell={canSell(user)}
                isStaff={isStaff(user)}
                canReviewFeedback={canReviewFeedback(user)}
              />
            ) : (
              <div className="ml-1 flex items-center gap-1">
                <Link
                  href="/signin"
                  className="font-nav hidden rounded-[var(--radius-control)] px-3 py-1.5 text-[0.95rem] font-semibold whitespace-nowrap sm:block"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  {t.nav.signIn}
                </Link>
                <Link
                  href="/signup"
                  className="font-nav rounded-[var(--radius-control)] px-4 py-2 text-[0.95rem] font-bold whitespace-nowrap transition-transform hover:scale-[1.03]"
                  style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
                >
                  {t.nav.join}
                </Link>
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  )
}

