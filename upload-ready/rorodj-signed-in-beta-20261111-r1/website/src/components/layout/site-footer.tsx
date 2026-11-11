import Link from 'next/link'
import { LEGAL_FOOTER_LINKS } from '@/lib/legal'
import { MaskedWordmark } from './wordmark'
import { logoExists } from './logo-present'
import { LanguageSwitcher } from './language-switcher'
import { getDictionary, getLocale } from '@/lib/i18n/server'

/**
 * Site footer.
 *
 * Editorial rather than a link dump: an oversized wordmark and columns that
 * read as a masthead. The demo disclosure sits here permanently — a visitor
 * should never have to work out whether the catalogue is real.
 */

const COLUMNS: { title: string; links: { href: string; label: string }[] }[] = [
  {
    title: 'Marketplace',
    links: [
      { href: '/beats', label: 'Beats' },
      { href: '/services', label: 'Services' },
      { href: '/lyrics', label: 'Lyric lab' },
      { href: '/search', label: 'Search' },
      { href: '/cart', label: 'Cart' },
    ],
  },
  {
    title: 'Community',
    links: [
      { href: '/feed', label: 'Feed' },
      { href: '/', label: 'Discover' },
      { href: '/explore', label: 'Explore' },
      { href: '/events', label: 'Events' },
      { href: '/about', label: 'Über RORO' },
      { href: '/feedback', label: 'Feedback & ideas' },
      { href: '/app/messages', label: 'Messages' },
      { href: '/app/projects', label: 'Projects' },
      { href: '/app/connections', label: 'Connections' },
    ],
  },
  {
    title: 'Sell on RORO',
    links: [
      { href: '/app/tracks', label: 'Your tracks' },
      { href: '/app/tracks/new', label: 'Upload a track' },
      { href: '/app/services/new', label: 'Offer a service' },
      { href: '/app/dashboard', label: 'Dashboard' },
    ],
  },
  {
    title: 'Your account',
    links: [
      { href: '/app/library', label: 'Library' },
      { href: '/app/orders', label: 'Orders' },
      { href: '/app/settings', label: 'Settings' },
      { href: '/search', label: 'Search' },
    ],
  },
]

export async function SiteFooter() {
  const [locale, t] = await Promise.all([getLocale(), getDictionary()])
  const hasLogo = await logoExists()

  return (
    <footer className="mt-20" style={{ borderTop: '1px solid var(--border-subtle)' }}>
      <div className="shell-wide py-12">
        <div className="grid gap-10 lg:grid-cols-[1.4fr_2fr]">
          <div>
            {/* The same mark as the header, and at footer size the gloss,
                the travelling gleam and the stones actually have room to
                read — this is the one place on the page where the wordmark
                is large enough to be looked at rather than merely
                identified. */}
            {hasLogo ? (
              <MaskedWordmark className="w-full max-w-[340px]" />
            ) : (
              <p className="display-lg" style={{ color: 'var(--text-primary)' }}>
                RO<span style={{ color: 'var(--accent)' }}>RO</span>
              </p>
            )}
            <p className="mt-4 max-w-sm text-sm" style={{ color: 'var(--text-secondary)' }}>
              A marketplace, a studio floor and a paper trail. Built for the people who make the
              record, and for keeping straight who made what.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-8 sm:grid-cols-4">
            {COLUMNS.map((column) => (
              <div key={column.title}>
                <h2
                  className="mb-3 font-mono text-[11px] tracking-[0.18em] uppercase"
                  style={{ color: 'color-mix(in oklab, var(--accent) 55%, var(--text-muted))' }}
                >
                  {column.title}
                </h2>
                <ul className="flex flex-col gap-2">
                  {column.links.map((link) => (
                    <li key={link.href}>
                      <Link
                        href={link.href}
                        className="footer-link text-sm"
                      >
                        {link.label}
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>

        {/* Legal row, kept separate from the marketing columns and above the
            copyright line. § 5 DDG requires the Impressum to be reachable from
            every page in at most two clicks — this is that guarantee, so these
            links must not be moved behind a menu or dropped on any layout. */}
        <div className="rule mt-10 flex flex-wrap items-center justify-between gap-4 pt-6">
          <nav className="flex flex-wrap gap-x-5 gap-y-2 text-xs" aria-label="Rechtliches">
            {LEGAL_FOOTER_LINKS.map((doc) => (
              <Link key={doc.href} href={doc.href} className="footer-link">
                {doc.shortTitle}
              </Link>
            ))}
          </nav>

          {/* Keep language switching available on every screen size. */}
          <div className="flex items-center gap-2">
            <LanguageSwitcher locale={locale} label={t.nav.language} />

          </div>
        </div>

        <div
          className="mt-4 flex flex-col gap-3 text-xs sm:flex-row sm:items-center sm:justify-between"
          style={{ color: 'var(--text-muted)' }}
        >
          <p>© {new Date().getFullYear()} RORO music. Made for the studio floor.</p>
          <p>
            Licence wording in this demo has not been reviewed by a lawyer, and tax handling is
            mechanism only.
          </p>
        </div>
      </div>
    </footer>
  )
}
