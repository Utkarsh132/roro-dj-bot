import Link from 'next/link'
import type { Metadata } from 'next'
import { getDictionary } from '@/lib/i18n/server'
import { getCurrentUser } from '@/lib/auth'
import { db } from '@/lib/db'
import { resolveAssetUrls } from '@/lib/asset-url'
import { resolveTrackMotion } from '@/lib/track-motion'
import { listTracks } from '@/server/services/track-service'
import { BeatGrid } from '@/components/beats/beat-grid'
import type { BeatCardTrack } from '@/components/beats/beat-card'
import { cheapestLicenceOptionIds } from '@/app/beats/cheapest-licence'
import { formatCount } from '@/lib/cn'

export const metadata: Metadata = {
  title: 'Explore',
  description: 'Everything moving on RORO right now.',
  // The root layout sets `canonical: '/'`, and metadata is inherited, so a
  // page without this line tells a crawler it is a duplicate of the home
  // page — while the sitemap simultaneously recommends this URL. Every route
  // listed in `app/sitemap.ts` needs its own.
  alternates: { canonical: '/explore' },
}

export const dynamic = 'force-dynamic'

export default async function ExplorePage() {
  const t = await getDictionary()
  const actor = await getCurrentUser()

  const [page, tags, producers, moods] = await Promise.all([
    listTracks(actor, { sort: 'trending', limit: 30 }),
    db.hashtag.findMany({
      where: { postCount: { gt: 0 } },
      orderBy: [{ postCount: 'desc' }, { tag: 'asc' }],
      take: 18,
      select: { tag: true, label: true, postCount: true },
    }),
    db.user.findMany({
      where: { role: { in: ['PRODUCER', 'BOTH'] }, status: 'ACTIVE', deletedAt: null },
      orderBy: { followerCount: 'desc' },
      take: 12,
      select: {
        handle: true,
        displayName: true,
        followerCount: true,
        trackCount: true,
        profile: { select: { city: true, avatarAssetId: true } },
      },
    }),
    db.track.groupBy({
      by: ['mood'],
      where: { status: 'PUBLISHED', mood: { not: null } },
      _count: { mood: true },
      orderBy: { _count: { mood: 'desc' } },
      take: 10,
    }),
  ])

  const extras = await db.track.findMany({
    where: { id: { in: page.items.map((t) => t.id) } },
    select: { id: true, previewAssetId: true, waveformPeaks: true },
  })
  const extraById = new Map(extras.map((t) => [t.id, t]))
  const cheapest = await cheapestLicenceOptionIds(page.items.map((t) => t.id))
  const motionByTrack = await resolveTrackMotion(page.items.map((t) => t.id))

  const urls = await resolveAssetUrls([
    ...page.items.map((t) => t.artworkAssetId),
    ...extras.map((t) => t.previewAssetId),
    ...producers.map((p) => p.profile?.avatarAssetId),
  ])

  const tracks: BeatCardTrack[] = page.items.flatMap((track) => {
    const extra = extraById.get(track.id)
    const previewUrl = extra?.previewAssetId ? urls.get(extra.previewAssetId) : undefined
    if (!previewUrl) return []
    return [{
      id: track.id,
      slug: track.slug,
      title: track.title,
      producerHandle: track.producer.handle,
      producerName: track.producer.displayName,
      artworkUrl: track.artworkAssetId ? (urls.get(track.artworkAssetId) ?? null) : null,
      motionUrl: motionByTrack.get(track.id)?.url ?? null,
      motionKind: motionByTrack.get(track.id)?.kind ?? null,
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
      cheapestOptionId: cheapest.get(track.id) ?? null,
    }]
  })

  return (
    <main id="main" className="shell-wide py-8">
      <h1 className="feed-title shout neon">{t.browse.exploreTitle}</h1>
      <p className="mt-2 mb-8 text-sm" style={{ color: 'var(--text-secondary)' }}>
        Everything moving right now, ranked by real activity — plays that counted, saves that stuck.
      </p>

      {tags.length > 0 ? (
        <section className="mb-10">
          <h2 className="heading-rule mb-4 text-sm font-semibold" style={{ color: 'var(--text-muted)' }}>
            Topics
          </h2>
          <div className="flex flex-wrap gap-2">
            {tags.map((tag) => (
              <Link
                key={tag.tag}
                href={`/tags/${encodeURIComponent(tag.tag)}`}
                className="lift rounded-full border px-4 py-2 text-sm"
                style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
              >
                <span style={{ color: 'var(--accent)' }}>#</span>
                <span style={{ color: 'var(--text-primary)' }}>{tag.label}</span>
                <span className="ml-2 text-xs tabular-nums" style={{ color: 'var(--text-muted)' }}>
                  {tag.postCount}
                </span>
              </Link>
            ))}
          </div>
        </section>
      ) : null}

      {moods.length > 0 ? (
        <section className="mb-10">
          <h2 className="heading-rule mb-4 text-sm font-semibold" style={{ color: 'var(--text-muted)' }}>
            Moods
          </h2>
          <div className="scroll-x flex gap-2 pb-1">
            {moods.map(({ mood, _count }) =>
              mood ? (
                <Link
                  key={mood}
                  href={`/beats?mood=${encodeURIComponent(mood)}`}
                  className="lift shrink-0 rounded-[var(--radius-card)] border px-4 py-3"
                  style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
                >
                  <span className="block text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
                    {mood}
                  </span>
                  <span className="text-xs tabular-nums" style={{ color: 'var(--text-muted)' }}>
                    {_count.mood} beats
                  </span>
                </Link>
              ) : null,
            )}
          </div>
        </section>
      ) : null}

      <section className="mb-10">
        <h2 className="heading-rule mb-4 text-sm font-semibold" style={{ color: 'var(--text-muted)' }}>
          Producers
        </h2>
        <div className="card-grid gap-3" style={{ ["--card-min" as string]: "11rem" }}>
          {producers.map((producer) => {
            const avatarId = producer.profile?.avatarAssetId
            const avatar = avatarId ? urls.get(avatarId) : null
            return (
              <Link
                key={producer.handle}
                href={`/u/${producer.handle}`}
                className="lift edge-light flex flex-col items-center gap-2 rounded-[var(--radius-card)] border p-4 text-center"
                style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
              >
                <span
                  className="size-14 overflow-hidden rounded-full"
                  style={{ backgroundColor: 'var(--surface-inset)' }}
                >
                  {avatar ? (
                    // eslint-disable-next-line @next/next/no-img-element -- generated demo avatars are already sized
                    <img src={avatar} alt="" className="duotone size-full object-cover" />
                  ) : null}
                </span>
                <span className="w-full truncate text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
                  {producer.displayName}
                </span>
                <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  {formatCount(producer.followerCount)} followers
                </span>
              </Link>
            )
          })}
        </div>
      </section>

      <section>
        <h2 className="heading-rule mb-4 text-sm font-semibold" style={{ color: 'var(--text-muted)' }}>
          Trending beats
        </h2>
        {tracks.length > 0 ? (
          <BeatGrid tracks={tracks} isSignedIn={Boolean(actor)} />
        ) : (
          <p
            className="rounded-[var(--radius-card)] border p-8 text-center text-sm"
            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
          >
            Nothing is moving yet.
          </p>
        )}
      </section>
    </main>
  )
}
