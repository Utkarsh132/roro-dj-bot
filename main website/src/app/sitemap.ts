import type { MetadataRoute } from 'next'
import { getAllPosts } from '@/lib/blog'
import { db } from '@/lib/db'
import { getEnv } from '@/lib/env'
import { LEGAL_FOOTER_LINKS } from '@/lib/legal'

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
 * sitemap.xml
 *
 * Two rules shape this file.
 *
 *   * **A sitemap is a recommendation, not an inventory.** Every URL here is
 *     RORO telling a crawler "this page is worth your time and is meant for
 *     the public". So the filters below are stricter than the ones the pages
 *     themselves use: a draft, a soft-deleted row, a suspended account or a
 *     profile with nothing on it may still render for someone holding the
 *     link, but none of them belong in a recommendation.
 *   * **It must never break the build.** The queries run at build time, and a
 *     build machine frequently cannot reach the production database — Netlify
 *     and the Docker image both compile without one. A sitemap is the least
 *     important artefact in the deployment; it does not get to take the site
 *     down with it. See `safeQuery` below.
 *
 * Nothing here is gated on `RORO_ALLOW_INDEXING`: while the site is closed,
 * `robots.ts` simply does not advertise this file. Keeping it live means the
 * output can be read and checked *before* the switch is thrown, which is the
 * only useful time to check it.
 */

// The route is a cached Route Handler, so without this it would be generated
// once at build and then frozen for the life of the deployment. An hour is a
// reasonable trade: a new beat is discoverable the same day, and crawlers get
// a cheap file rather than two database queries and a directory walk per
// request.
export const revalidate = 3600

// ---------------------------------------------------------------------------
// Caps
// ---------------------------------------------------------------------------

/**
 * Per-collection limits.
 *
 * The protocol allows 50,000 URLs per file, and these totals sit far below it —
 * deliberately, because the binding constraint is not the protocol. Crawl
 * budget for a domain with no authority is small, and burying twelve good
 * legal-content pages under ten thousand listing pages is how a new site gets
 * crawled shallowly. When any collection starts pressing against its cap, the
 * answer is `generateSitemaps()` and a split by entity, not a bigger number
 * here.
 */
const MAX_TRACKS = 5000
const MAX_PROFILES = 5000
// Lower than the others on purpose: the set is bounded by how many nights are
// actually still to come, which is a far smaller number than the catalogue.
const MAX_EVENTS = 1000

// ---------------------------------------------------------------------------
// Static routes
// ---------------------------------------------------------------------------

/**
 * Public routes that exist regardless of what is in the database.
 *
 * `lastModified` is deliberately absent on most of them. The honest value would
 * be "whenever someone last edited the component", which is not something this
 * process knows; stamping the build time instead would tell every crawler that
 * every page changed on every deploy, and a lastmod that is always today is a
 * lastmod that gets ignored. The legal pages are the exception — those carry a
 * real version date, see below.
 *
 * Every path here must resolve to a page that returns 200. That sounds obvious
 * and is the mistake this file has already made once: `/services/<slug>` was
 * listed for a route that was never built. A recommendation a crawler cannot
 * fetch costs more than a missing one.
 */
type ChangeFrequency = NonNullable<MetadataRoute.Sitemap[number]['changeFrequency']>

const STATIC_ROUTES: ReadonlyArray<{
  path: string
  priority: number
  changeFrequency: ChangeFrequency
}> = [
  { path: '', priority: 1, changeFrequency: 'weekly' },
  { path: '/beats', priority: 0.9, changeFrequency: 'daily' },
  { path: '/services', priority: 0.9, changeFrequency: 'daily' },
  // Daily because the listing reorders itself as dates pass, not because rows
  // are added often. `/events/<slug>` detail pages are appended below from the
  // database — unlike `/services`, that route genuinely exists.
  { path: '/events', priority: 0.8, changeFrequency: 'daily' },
  // The commercial wedge lives in written content, so the blog outranks the
  // marketplace surfaces that currently have almost nothing in them.
  { path: '/blog', priority: 0.9, changeFrequency: 'weekly' },
  { path: '/explore', priority: 0.7, changeFrequency: 'daily' },
  { path: '/lyrics', priority: 0.6, changeFrequency: 'monthly' },
  { path: '/faq', priority: 0.6, changeFrequency: 'monthly' },
  // Higher than /faq: "Über RORO" is what a reader checks before trusting a
  // marketplace with money, and it carries the positioning the blog expands on.
  { path: '/about', priority: 0.7, changeFrequency: 'monthly' },
  { path: '/feed', priority: 0.4, changeFrequency: 'daily' },
  // Lowest of the set: an internal search page is a template, and the results
  // it renders belong to the pages they point at.
  { path: '/search', priority: 0.3, changeFrequency: 'weekly' },
]

// ---------------------------------------------------------------------------
// Query guard
// ---------------------------------------------------------------------------

/**
 * Runs a source, or gives up quietly.
 *
 * Degrading to the static routes is the correct failure mode: a sitemap missing
 * its listings is a minor, self-healing SEO problem — the next successful
 * revalidation fixes it — whereas a failed build blocks a release. The error is
 * logged rather than swallowed so a permanently broken sitemap is still visible
 * in the build output.
 *
 * It wraps the filesystem the same way it wraps the database. That is not
 * belt-and-braces: a malformed article still fails the build loudly, because
 * `generateStaticParams` in `app/blog/[slug]` reads the same files without a
 * guard. The loud failure belongs on the route that owns the content, not on
 * the sitemap.
 */
async function safeSource<T>(label: string, run: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await run()
  } catch (error) {
    // `error.message` alone is not enough. A Prisma connection failure arrives
    // with an empty message, which logged a bare `[sitemap] skipped tracks:` —
    // visible, but useless to whoever has to work out why the sitemap shrank.
    // The whole error goes to the console so the name and cause survive.
    console.warn(`[sitemap] skipped ${label}:`, error)
    return fallback
  }
}

// ---------------------------------------------------------------------------
// Sitemap
// ---------------------------------------------------------------------------

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const { appUrl } = getEnv()
  const url = (path: string) => `${appUrl}${path}`

  const staticEntries: MetadataRoute.Sitemap = STATIC_ROUTES.map((route) => ({
    url: url(route.path),
    changeFrequency: route.changeFrequency,
    priority: route.priority,
  }))

  // The legal pages are the one place where a real modification date exists:
  // `lib/legal` versions each document by the ISO date its wording last
  // changed, because consent is recorded against that version. Reusing it here
  // keeps the sitemap truthful for free.
  const legalEntries: MetadataRoute.Sitemap = LEGAL_FOOTER_LINKS.map((doc) => ({
    url: url(doc.href),
    lastModified: doc.version,
    changeFrequency: 'yearly',
    priority: 0.3,
  }))

  // No `/services/<slug>` entries. `src/app/services` holds only `page.tsx`, so
  // the detail route does not exist and every one of those URLs is a 404 — and
  // a sitemap full of 404s is worse than a sitemap without them: it is the one
  // signal that tells a crawler this domain's recommendations cannot be
  // trusted. The listing page `/services` is real and stays in STATIC_ROUTES.
  // When the detail route lands, add the query back — the ACTIVE/DRAFT/PAUSED
  // filter it needs is the same shape as the track query below.
  const [tracks, profiles, events] = await Promise.all([
    safeSource(
      'tracks',
      () =>
        db.track.findMany({
          where: {
            // PUBLISHED only. UNLISTED exists precisely so a producer can share
            // a link without being listed, and submitting those URLs would
            // break that promise. DRAFT, PROCESSING, ARCHIVED and TAKEN_DOWN
            // all 404 for the public.
            status: 'PUBLISHED',
            deletedAt: null,
            // A track outlives its producer's account in the database but not
            // on the site: /beats/[slug] renders the producer, so a track
            // belonging to a deleted or suspended account is not a public page.
            producer: { status: 'ACTIVE', deletedAt: null },
          },
          select: { slug: true, updatedAt: true },
          orderBy: { publishedAt: 'desc' },
          take: MAX_TRACKS,
        }),
      [],
    ),
    safeSource(
      'profiles',
      () =>
        db.user.findMany({
          where: {
            // Narrower than `user-service`'s public rule, which also renders
            // PENDING_VERIFICATION and RESTRICTED. Those pages exist, but an
            // account that has not confirmed its address or is under a
            // moderation restriction is not one to recommend to a crawler.
            status: 'ACTIVE',
            deletedAt: null,
            // A user row without a Profile row is a signup that never filled
            // anything in — a thin page, and thin pages on a young domain cost
            // more than they return.
            profile: { isNot: null },
          },
          select: {
            handle: true,
            profile: { select: { updatedAt: true } },
          },
          // Capped, so the cap should keep the profiles worth crawling. Track
          // count is the closest proxy for "this page has something on it".
          orderBy: [{ trackCount: 'desc' }, { createdAt: 'desc' }],
          take: MAX_PROFILES,
        }),
      [],
    ),
    safeSource(
      'events',
      () =>
        db.event.findMany({
          where: {
            // PUBLISHED only. A PENDING submission has not been read by anyone
            // yet, and recommending it to a crawler would publish it ahead of
            // the review step that is the whole point of the queue. CANCELLED
            // pages stay reachable for people who marked interest, but a
            // called-off night is not worth a crawl.
            status: 'PUBLISHED',
            deletedAt: null,
            host: { status: 'ACTIVE', deletedAt: null },
            // Past dates drop out. Unlike a track, an event expires: a listing
            // recommending last March is the clearest possible signal that a
            // domain's sitemap is not maintained.
            startsAt: { gte: new Date() },
          },
          select: { slug: true, updatedAt: true },
          orderBy: { startsAt: 'asc' },
          take: MAX_EVENTS,
        }),
      [],
    ),
  ])

  const trackEntries: MetadataRoute.Sitemap = tracks.map((track) => ({
    url: url(`/beats/${track.slug}`),
    lastModified: track.updatedAt,
    changeFrequency: 'monthly',
    priority: 0.8,
  }))

  // Articles are Markdown files under `content/blog`, not database rows, so they
  // are read here rather than queried above — `lib/blog` is the only thing that
  // knows where they live. `getAllPosts` has already dropped drafts in
  // production, which is the filter that matters: an unfinished article
  // submitted to a crawler is the one mistake a sitemap can make that a later
  // revalidation does not undo.
  //
  // Highest priority of any collection. These pages are the commercial wedge —
  // GEMA, § 19 UStG, PStTG — and they are the only URLs here that a German
  // producer might search for without knowing RORO exists.
  const blogEntries: MetadataRoute.Sitemap = (await safeSource('blog', getAllPosts, [])).map(
    (post) => ({
      url: url(`/blog/${post.slug}`),
      // The front matter's `updated`, which the author bumps when a figure in
      // the article actually changes. A file mtime would move on every checkout
      // and a rebuild would claim every article was revised today.
      lastModified: post.updatedAt,
      changeFrequency: 'yearly',
      priority: 0.9,
    }),
  )

  const profileEntries: MetadataRoute.Sitemap = profiles.map((user) => ({
    url: url(`/u/${user.handle}`),
    // `Profile.updatedAt`, not `User.updatedAt`. The user row carries
    // `lastLoginAt` and `lastSeenAt`, so signing in bumps its timestamp — that
    // column answers "when was this person here", not "when did this page
    // change", and using it would make every lastmod meaningless.
    lastModified: user.profile?.updatedAt,
    changeFrequency: 'weekly',
    priority: 0.6,
  }))

  const eventEntries: MetadataRoute.Sitemap = events.map((event) => ({
    url: url(`/events/${event.slug}`),
    lastModified: event.updatedAt,
    // An event page's content is fixed once written; what changes is whether
    // it is still ahead, and that is handled by dropping past dates above.
    changeFrequency: 'weekly',
    priority: 0.7,
  }))

  return [
    ...staticEntries,
    ...blogEntries,
    ...eventEntries,
    ...trackEntries,
    ...profileEntries,
    ...legalEntries,
  ]
}
