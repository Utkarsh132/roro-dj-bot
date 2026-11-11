import type { Metadata, Viewport } from 'next'
import { PlayerProvider } from '@/components/player/player-store'
import { GlobalPlayer } from '@/components/player/global-player'
import { TopNav } from '@/components/layout/top-nav'
import { SiteFooter } from '@/components/layout/site-footer'
import { recordPageView } from '@/server/services/traffic-service'
import { headers } from 'next/headers'
import { hasImprintDetails } from '@/lib/legal'
import { ClickNotes } from '@/components/effects/click-notes'
import { Mascot } from '@/components/effects/mascot'
import { LogoFilters } from '@/components/layout/logo-filters'
import { bannerFont, displayFont, navFont } from './fonts'
import { getLocale } from '@/lib/i18n/server'
import { getEnv } from '@/lib/env'
import { SITE_DESCRIPTION, SITE_NAME, SiteJsonLd } from '@/components/seo/json-ld'
import './globals.css'

/**
 * Whether this deployment may be indexed.
 *
 * Both conditions are required. RORO_ALLOW_INDEXING is the deliberate switch;
 * hasImprintDetails() is the safety catch, because a German commercial site
 * indexed without a § 5 DDG Impressum is the most commonly abgemahnt defect
 * there is — and Abmahnungen find sites through search. Making it impossible
 * to be indexed and non-compliant at the same time is worth more than the
 * flexibility of separating them.
 */
function indexingAllowed(): boolean {
  return process.env.RORO_ALLOW_INDEXING?.trim() === 'true' && hasImprintDetails()
}

export const metadata: Metadata = {
  // Every absolute URL Next composes — canonical, og:image, og:url — is built
  // from this. It reads APP_URL rather than a literal domain so a preview
  // deployment labels itself as itself instead of claiming to be production,
  // which is the failure mode that gets a staging URL indexed under the real
  // brand. `appUrl` is already stripped of a trailing slash by the env loader.
  metadataBase: new URL(getEnv().appUrl),
  title: {
    // German, because the market is Germany and the searches this has to answer
    // are German. Descriptive rather than promotional: it names what changes
    // hands and what you do with it, then stops. The brand is never the bare
    // word — `rororo` is Rowohlt's paperback imprint and owns that query.
    default: 'RORO Musik — Beats, Mixing und Studiozeit kaufen und verkaufen',
    template: `%s · ${SITE_NAME}`,
  },
  description: SITE_DESCRIPTION,
  applicationName: SITE_NAME,
  alternates: {
    // A canonical set here is inherited by every route that does not declare
    // its own, so this value is only correct for `/`. It is still worth having
    // — the home page is the one that collects tracking parameters — but before
    // `robots` below is relaxed, every route that should rank needs its own
    // one-line `alternates.canonical`.
    //
    // Deliberately no `languages` map: the locale lives in a cookie rather than
    // the URL (see `lib/i18n/config.ts`), so both languages are served from the
    // same address and there is no second URL an hreflang could point at.
    // Emitting one would be a false statement to a crawler.
    canonical: '/',
  },
  openGraph: {
    type: 'website',
    siteName: SITE_NAME,
    // The document language follows the visitor's cookie, but a share card and
    // a search snippet are read by the German market either way, so they stay
    // German. `alternateLocale` records that an English rendering of the same
    // URL exists — which is true, and is all it claims.
    locale: 'de_DE',
    alternateLocale: ['en_US'],
    // No title or description here on purpose: Next fills both from the page's
    // own `title`/`description` when they are absent, so a page that sets a
    // title gets a matching share card without restating it. Setting them here
    // would freeze every card to the home page's wording.
    //
    // No image either. The only brand asset in the repo is a 480×171 wordmark,
    // and every network crops a share image towards 2:1 or 1:1 — either cuts
    // the letters off. A purpose-built 1200×630 image belongs in
    // `app/opengraph-image`; until it exists, no image beats a mangled one.
  },
  twitter: {
    // `summary` rather than `summary_large_image` for the same reason: the large
    // card is built around an image this site does not have yet. Title and
    // description are inherited from the Open Graph block above.
    card: 'summary',
  },
  // Indexing is gated on exactly the same condition as robots.txt: the
  // operator has opted in AND the Impressum is filled in. Two locks that can
  // disagree is worse than one — a page that says "index me" while robots.txt
  // says "do not" is a contradiction search engines resolve unpredictably, and
  // whichever wins, one of the two is lying about what the operator intended.
  // iOS reads these rather than the manifest for home-screen behaviour: without
  // them an installed RORO opens in a browser chrome with a bookmark icon,
  // which is a website on a home screen rather than an app.
  appleWebApp: {
    capable: true,
    title: 'RORO',
    // Translucent so the page paints under the status bar — the bottom tab
    // bar already reserves the safe area at the other end.
    statusBarStyle: 'black-translucent',
  },
  robots: indexingAllowed()
    ? { index: true, follow: true }
    : { index: false, follow: false },
}

export const viewport: Viewport = {
  // Match the single dark palette from the first server-rendered paint.
  themeColor: '#000000',
  colorScheme: 'dark',
  width: 'device-width',
  // Lets the app paint into the safe area on a notched iPhone, which is what
  // the bottom tab bar's env(safe-area-inset-bottom) padding is written for.
  viewportFit: 'cover',
  initialScale: 1,
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  // The document language has to match what is actually rendered — screen
  // readers pick pronunciation from it, and a German page announced as English
  // is read aloud with the wrong phonemes.
  const locale = await getLocale()

  return (
    <html lang={locale} className={`${displayFont.variable} ${navFont.variable} ${bannerFont.variable}`} data-theme="dark">
      <head>
        {/* Organization and WebSite, on every page rather than only the home
            page: a crawler that lands on a beat still needs to resolve who
            publishes the catalogue and how to search it. */}
        <SiteJsonLd />
      </head>
      <body className="min-h-screen antialiased">
        <a
          href="#main"
          className="visually-hidden focus:not-sr-only focus:absolute focus:top-3 focus:left-3 focus:z-[100] focus:rounded-md focus:px-4 focus:py-2"
          style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
        >
          Skip to content
        </a>

        {/* The player provider wraps the router outlet so a single <audio>
            element survives navigation and playback is never interrupted by a
            route change. */}
        <LogoFilters />
        {/* The decorative ground is gone: a <Backdrop /> of drifting coloured
            blobs and SVG speaker cones, cassette reels, discs and stars, plus
            scanlines, a scan sweep and a grain overlay. Five layers of texture
            under a marketplace that sells other people's artwork — the ground
            was competing with the product. The page now sits on flat black.

            All five components still exist and are unreferenced, so restoring
            any of them is re-adding one line. */}
        <ClickNotes />

        <PlayerProvider>
          <div className="flex min-h-screen flex-col pb-(--spacing-player)">
            {/* Recorded here because the root layout renders once per page and
                nothing else sees every route. Fire-and-forget and silent by
                design — a failed insert is a gap in a chart, while a thrown one
                would be a 500 on a page somebody is reading. */}
            {await (async () => {
              const path = (await headers()).get('x-pathname') ?? '/'
              void recordPageView(path)
              return null
            })()}
            <TopNav />
            <div className="flex-1">{children}</div>
            <SiteFooter />
            {/* Fixed to the bottom on phones, so the last of the page has to
                clear it — otherwise the footer's final row sits permanently
                behind the bar and cannot be scrolled into view. The bar itself
                renders inside the header, where the signed-in user is known. */}
            <div className="h-16 md:hidden" aria-hidden />
          </div>
          <GlobalPlayer />
          <Mascot />
        </PlayerProvider>
      </body>
    </html>
  )
}
