import Link from 'next/link'
import { db } from '@/lib/db'
import { getCurrentUser } from '@/lib/auth'
import { resolveAssetUrls } from '@/lib/asset-url'
import { listTracks } from '@/server/services/track-service'
import { getDictionary } from '@/lib/i18n/server'
import { BeatGrid } from '@/components/beats/beat-grid'
import { LyricTyper } from '@/components/home/lyric-typer'
import { BannerVideo } from '@/components/home/banner-video'
import { EventCard } from '@/components/events/event-card'
import { listEvents } from '@/server/services/event-service'
import { Bento } from '@/components/home/bento'
import type { BeatCardTrack } from '@/components/beats/beat-card'

export const metadata = {
  title: 'RORO music — beats, collaboration and rights for music makers',
}

/** Shared shaping for the two rails below, so they cannot drift apart. */
async function loadRail(
  sort: 'trending' | 'newest',
  limit: number,
): Promise<BeatCardTrack[]> {
  const actor = await getCurrentUser()
  const page = await listTracks(actor, { sort, limit })

  const extras = await db.track.findMany({
    where: { id: { in: page.items.map((t) => t.id) } },
    select: { id: true, previewAssetId: true, waveformPeaks: true },
  })
  const extraById = new Map(extras.map((t) => [t.id, t]))

  const urls = await resolveAssetUrls([
    ...page.items.map((t) => t.artworkAssetId),
    ...extras.map((t) => t.previewAssetId),
  ])

  return page.items.flatMap((track) => {
    const extra = extraById.get(track.id)
    const previewUrl = extra?.previewAssetId ? urls.get(extra.previewAssetId) : undefined
    // A card whose play button cannot work is a dead control, so tracks without
    // a playable preview are left out of the rail entirely.
    if (!previewUrl) return []

    return [{
      id: track.id,
      slug: track.slug,
      title: track.title,
      producerHandle: track.producer.handle,
      producerName: track.producer.displayName,
      artworkUrl: track.artworkAssetId ? (urls.get(track.artworkAssetId) ?? null) : null,
      previewUrl,
      durationSeconds: track.durationSeconds,
      waveformPeaks: Array.isArray(extra?.waveformPeaks) ? (extra.waveformPeaks as number[]) : null,
      fromPriceMinor: track.fromPriceMinor,
      currency: track.currency ?? 'EUR',
      bpm: track.bpm,
      musicalKey: track.musicalKey,
      genre: track.genre,
      mood: track.mood,
      playCount: track.playCount,
      saveCount: track.saveCount,
    }]
  })
}

export default async function HomePage() {

  const t = await getDictionary()

  const [trending, newest, producers, genres, stats, events] = await Promise.all([
    loadRail('trending', 10),
    loadRail('newest', 5),
    db.user.findMany({
      where: { role: { in: ['PRODUCER', 'BOTH'] }, status: 'ACTIVE', deletedAt: null },
      orderBy: { followerCount: 'desc' },
      take: 8,
      select: {
        handle: true,
        displayName: true,
        followerCount: true,
        trackCount: true,
        profile: { select: { tagline: true, city: true, avatarAssetId: true, availability: true } },
      },
    }),
    db.track.groupBy({
      by: ['genre'],
      where: { status: 'PUBLISHED', genre: { not: null } },
      _count: { genre: true },
      orderBy: { _count: { genre: 'desc' } },
      take: 8,
    }),
    Promise.all([
      db.track.count({ where: { status: 'PUBLISHED' } }),
      db.user.count({ where: { role: { in: ['PRODUCER', 'BOTH'] }, deletedAt: null } }),
      db.service.count({ where: { status: 'ACTIVE' } }),
    ]),
    // Soonest first, and only what is still ahead — listEvents handles both.
    listEvents({ limit: 4 }),
  ])

  const avatarUrls = await resolveAssetUrls(producers.map((p) => p.profile?.avatarAssetId))
  const [trackTotal, producerTotal, serviceTotal] = stats

  return (
    <main id="main" className="shell-wide py-8 sm:py-12">
      {/* One card for the entire page rather than a panel per section. Several
          stacked cards on a patterned ground read as a pile of boxes; a single
          surface reads as a page, and the sky then frames it instead of showing
          through every gap. */}
      <div className="page-card">
      {/* Two columns rather than a figure floated over the copy: at full-bleed
          width, absolute positioning put him wherever the viewport happened to
          be wide, and the section's overflow-hidden then clipped whatever hung
          past the edge. A grid gives the copy and the figure each their own
          track, so they stay aligned to the same page gutters at every size.

          One column below lg — a figure beside a headline on a phone leaves
          neither enough room to be worth having. */}
      {/* A raised card floating on the sky, with the figure breaking out past
          its top edge. Deliberately NOT overflow-hidden: clipping is what would
          stop him breaking out, and him breaking out is the entire effect. */}
      {/* Poster hero. The reference had its headline baked into the image; the
          picture and the words are split here so the message can be
          translated, reflow on a phone, be selected, be read aloud, and stay
          sharp on a dense display. The plate keeps the splatter, the silhouette
          and the brush stroke. */}
      <section className="banner banner--video">
        <div className="banner-copy">
          <h1 className="banner-title">
            {t.home.heroLine1}
            <br />
            <span className="banner-title-em">{t.home.heroLine2}</span>
          </h1>

          <p className="banner-sub">{t.home.heroBody}</p>

          <div className="banner-actions">
            <Link href="/services" className="banner-cta">
              {t.home.takeAListen}
            </Link>
            <Link href="/beats" className="banner-link">
              {t.home.browseBeats}
              <span aria-hidden>→</span>
            </Link>
          </div>

          {/* Three promises, not three counters.
              A count is only persuasive once it is large: "50 beats" invites
              the reader to compare it with a catalogue of a hundred thousand
              and decide this place is empty. These say what the platform does
              differently instead, which is true on day one and still true at a
              million. The real counts are still on the ticker above, where they
              read as activity rather than as a boast. */}
          <ul className="banner-promises">
            <li>
              <span className="banner-promise-lead">{t.home.promise1Lead}</span>
              {t.home.promise1Body}
            </li>
            <li>
              <span className="banner-promise-lead">{t.home.promise2Lead}</span>
              {t.home.promise2Body}
            </li>
            <li>
              <span className="banner-promise-lead">{t.home.promise3Lead}</span>
              {t.home.promise3Body}
            </li>
          </ul>
        </div>

        {/* Decorative: the message is entirely in the text over it, so the
            loop carries no alt text and no audio track. */}
        <BannerVideo name="hero-banner" className="banner-art banner-art--video" />
      </section>


      {/* Lyric lab, as its own poster. Same construction as the hero: the
          reference had the headline baked in, so picture and words are split
          and the type is rebuilt beside the plate. */}
      <section className="mb-14">
        <Link href="/lyrics" className="banner banner--lyric group">
          <div className="banner-copy">
            {/* h2, not h1. The hero above already owns the page's single h1,
                and a second one made the document claim two top-level
                subjects — which flattens the outline for a screen reader and
                is what `getByRole('heading', { level: 1 })` was tripping over
                in the marketplace e2e spec. */}
            <h2 className="banner-title banner-title--sm">
              {t.home.lyricLine1}
              <br />
              <span className="banner-title-em">{t.home.lyricLine2}</span>
            </h2>

            <p className="banner-sub">
              {t.home.lyricBody}
            </p>

            <LyricTyper />

            <div className="banner-actions">
              <span className="banner-cta">{t.home.lyricCta}</span>
            </div>
          </div>

          {/* Decorative: the message is entirely in the text beside it. */}
          <div className="banner-art banner-art--lyric" aria-hidden />
        </Link>
      </section>


      <Section title={t.home.trending} href="/beats?sort=trending">
        {trending.length > 0 ? (
          <BeatGrid tracks={trending} layout="marquee" />
        ) : (
          <Empty>{t.home.trendingEmpty}</Empty>
        )}
      </Section>

      {/* How it works.
          The page showed what was for sale without ever saying how a sale
          happens here — which is the thing a first-time visitor to a
          marketplace they have not heard of actually needs, and the thing that
          separates RORO from a catalogue with a checkout bolted on. Four
          steps, each naming a concrete mechanism rather than a benefit. */}
      <section className="mb-14">
        <h2 className="display-lg" style={{ color: 'var(--text-primary)' }}>
          {t.home.howTitle}
        </h2>
        <p className="mt-2 mb-6 text-sm" style={{ color: 'var(--text-secondary)' }}>
          {t.home.howIntro}
        </p>

        <ol className="card-grid gap-3" style={{ ['--card-min' as string]: '16rem' }}>
          {[
            { n: '01', title: t.home.how1Title, body: t.home.how1Body, href: '/beats' },
            { n: '02', title: t.home.how2Title, body: t.home.how2Body, href: '/faq' },
            { n: '03', title: t.home.how3Title, body: t.home.how3Body, href: '/faq' },
            { n: '04', title: t.home.how4Title, body: t.home.how4Body, href: '/events' },
          ].map((step) => (
            <li key={step.n}>
              <Link
                href={step.href}
                className="flex h-full flex-col rounded-[var(--radius-card)] border p-5 transition-colors hover:border-[var(--border-strong)]"
                style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
              >
                <span
                  className="font-nav text-[10px] font-semibold tracking-[0.26em] uppercase"
                  style={{ color: 'var(--accent)' }}
                >
                  {step.n}
                </span>
                <span
                  className="mt-2 text-base font-semibold"
                  style={{ color: 'var(--text-primary)' }}
                >
                  {step.title}
                </span>
                <span className="mt-2 text-sm" style={{ color: 'var(--text-secondary)' }}>
                  {step.body}
                </span>
              </Link>
            </li>
          ))}
        </ol>
      </section>

      <Section title={t.home.eventsTitle} href="/events">
        <p className="-mt-2 mb-4 text-sm" style={{ color: 'var(--text-secondary)' }}>
          {t.home.eventsBlurb}
        </p>
        {events.items.length > 0 ? (
          <div className="card-grid gap-3" style={{ ['--card-min' as string]: '22rem' }}>
            {events.items.map((event) => (
              <EventCard key={event.id} event={event} t={t} />
            ))}
          </div>
        ) : (
          <Empty>{t.home.eventsEmpty}</Empty>
        )}
      </Section>

      <Bento />

      <Section title={t.home.byGenre}>
        <div className="scroll-x flex gap-2 pb-1">
          {genres.map(({ genre, _count }) =>
            genre ? (
              <Link
                key={genre}
                href={`/beats?genre=${encodeURIComponent(genre)}`}
                className="shrink-0 rounded-[var(--radius-card)] border px-4 py-3 transition-colors hover:border-[var(--accent)]"
                style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
              >
                <span className="block text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
                  {genre}
                </span>
                <span className="text-xs tabular-nums" style={{ color: 'var(--text-muted)' }}>
                  {_count.genre} {_count.genre === 1 ? t.home.beat : t.home.beats}
                </span>
              </Link>
            ) : null,
          )}
        </div>
      </Section>

      <Section title={t.home.producersToDiscover}>
        <div className="card-grid gap-3" style={{ ["--card-min" as string]: "15rem" }}>
          {producers.map((producer) => {
            const avatar = producer.profile?.avatarAssetId
              ? avatarUrls.get(producer.profile.avatarAssetId)
              : null
            return (
              <Link
                key={producer.handle}
                href={`/u/${producer.handle}`}
                className="flex items-center gap-3 rounded-[var(--radius-card)] border p-3 transition-colors hover:border-[var(--border-strong)]"
                style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
              >
                <span
                  className="size-11 shrink-0 overflow-hidden rounded-full"
                  style={{ backgroundColor: 'var(--surface-inset)' }}
                >
                  {avatar ? (
                    // eslint-disable-next-line @next/next/no-img-element -- generated demo avatars are already sized
                    <img src={avatar} alt="" className="size-full object-cover" loading="lazy" />
                  ) : null}
                </span>
                <span className="min-w-0">
                  <span
                    className="block truncate text-sm font-medium"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    {producer.displayName}
                  </span>
                  <span className="block truncate text-xs" style={{ color: 'var(--text-muted)' }}>
                    {producer.profile?.city ?? `@${producer.handle}`} · {producer.trackCount} beats
                  </span>
                </span>
              </Link>
            )
          })}
        </div>
      </Section>

      <Section title={t.home.justAdded} href="/beats?sort=newest">
        {newest.length > 0 ? <BeatGrid tracks={newest} layout="marquee" /> : <Empty>{t.home.justAddedEmpty}</Empty>}
      </Section>
      </div>
    </main>
  )
}

function Section({
  title,
  href,
  children,
}: {
  title: string
  href?: string
  children: React.ReactNode
}) {
  return (
    <section className="mb-10">
      <div className="mb-4 flex items-baseline justify-between gap-4">
        <h2 className="display-lg" style={{ color: 'var(--text-primary)' }}>
          {title}
        </h2>
        {href ? (
          <Link href={href} className="text-sm hover:underline" style={{ color: 'var(--accent)' }}>
            See all
          </Link>
        ) : null}
      </div>
      {children}
    </section>
  )
}


function Empty({ children }: { children: React.ReactNode }) {
  return (
    <p
      className="rounded-[var(--radius-card)] border p-8 text-center text-sm"
      style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
    >
      {children}
    </p>
  )
}
