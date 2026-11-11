import type { MetadataRoute } from 'next'
import { getEnv } from '@/lib/env'
import { hasImprintDetails } from '@/lib/legal'

/**
 * Rendered per request, not at build time.
 *
 * Next caches robots.js and sitemap.js by default, so both were prerendered
 * during `docker build` — where APP_URL is a build placeholder — and shipped
 * with `http://localhost:3000` baked into every URL. The running container had
 * the correct APP_URL all along; these two files simply never read it.
 *
 * A sitemap advertising localhost is worse than no sitemap, so this is
 * force-dynamic rather than a build-time value. Both are tiny and served rarely.
 */
export const dynamic = 'force-dynamic'


/**
 * robots.txt
 *
 * **Closed by default. This is a policy decision, not a performance tweak.**
 *
 * A German site that is reachable by search engines is a commercial offering,
 * and a commercial offering owes § 5 DDG a complete Impressum, a
 * Datenschutzerklärung, AGB and a Widerrufsbelehrung whose wording has actually
 * been reviewed. RORO-BRAIN.md records those documents as unfinished, so the
 * site stays out of the index until they are done. Getting indexed early costs
 * nothing to fix technically and everything to fix legally: an Abmahnung
 * against a brand nobody has heard of yet is not a setback, it is the end of
 * the runway.
 *
 * So the switch is inverted from the usual shape. Opening the site requires two
 * deliberate acts — setting `RORO_ALLOW_INDEXING=true` *and* filling in real
 * Impressum details. Anything else, including a typo, an unset variable, a
 * misconfigured deploy or a preview environment nobody remembered to gate,
 * yields `Disallow: /`. A mistake in this file should always fail towards
 * invisible.
 *
 * The flag is read from raw `process.env` rather than the validated env in
 * `lib/env`, following the precedent `hasImprintDetails()` sets: this is a
 * rendering condition, not part of the boot contract. A missing value must
 * produce a closed robots.txt, never a crashed build — a build that dies here
 * would be repaired under time pressure, and the fastest repair is to delete
 * the gate.
 */

/** Paths that stay disallowed even once the site is open. */
const ALWAYS_DISALLOWED = [
  '/api/',
  '/admin',
  // The signed-in application. Every page behind it is personal, and none of it
  // renders anything for a crawler anyway.
  '/app/',
  '/cart',
  '/checkout',
  '/signin',
  '/signup',
  '/verify-email',
  '/forgot-password',
  '/reset-password',
]

export default function robots(): MetadataRoute.Robots {
  const { appUrl } = getEnv()

  // `Host` wants a bare domain, not an origin, so the hostname is taken from
  // the configured app URL rather than emitting the whole `https://…` string.
  const host = new URL(appUrl).host

  const indexingAllowed = process.env.RORO_ALLOW_INDEXING?.trim() === 'true' && hasImprintDetails()

  if (!indexingAllowed) {
    // No `sitemap:` line while closed, on purpose. `Disallow` stops crawling,
    // not indexing — a URL a crawler learns about elsewhere can still surface
    // as a bare result. Announcing a sitemap here would hand out exactly that
    // list of URLs while claiming they must not be fetched, which is the worst
    // of both. The sitemap route stays live and inspectable by hand; it is just
    // not advertised.
    return {
      rules: { userAgent: '*', disallow: '/' },
      host,
    }
  }

  return {
    rules: {
      userAgent: '*',
      allow: '/',
      disallow: ALWAYS_DISALLOWED,
    },
    sitemap: `${appUrl}/sitemap.xml`,
    host,
  }
}
