import { readWaveformPeaks } from '@/lib/audio/waveform'
import Link from 'next/link'
import type { Metadata } from 'next'
import { getDictionary } from '@/lib/i18n/server'
import { getCurrentUser } from '@/lib/auth'
import { resolveAssetUrls } from '@/lib/asset-url'
import { resolveTrackMotion } from '@/lib/track-motion'
import { listTracks, type TrackSort } from '@/server/services/track-service'
import { db } from '@/lib/db'
import { BeatGrid } from '@/components/beats/beat-grid'
import type { BeatCardTrack } from '@/components/beats/beat-card'
import { cheapestLicenceOptionIds } from './cheapest-licence'

export const metadata: Metadata = {
  title: 'Beats',
  description: 'Browse and license beats from producers on RORO.',
  // The root layout sets `canonical: '/'`, and metadata is inherited, so a
  // page without this line tells a crawler it is a duplicate of the home
  // page — while the sitemap simultaneously recommends this URL. Every route
  // listed in `app/sitemap.ts` needs its own.
  alternates: { canonical: '/beats' },
}

const SORTS: { value: TrackSort; label: string }[] = [
  { value: 'recommended', label: 'Recommended' },
  { value: 'trending', label: 'Trending' },
  { value: 'newest', label: 'Newest' },
  { value: 'most_played', label: 'Most played' },
  { value: 'most_saved', label: 'Most saved' },
  { value: 'price_asc', label: 'Price' },
]

const PAGE_SIZE = 24

interface PageProps {
  // Filters live in the URL so a filtered view is shareable and the browser's
  // back button behaves the way people expect from a marketplace.
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

export default async function BeatsPage({ searchParams }: PageProps) {
  const t = await getDictionary()
  const params = await searchParams
  const actor = await getCurrentUser()

  const sortParam = first(params.sort)
  const sort = (SORTS.find((s) => s.value === sortParam)?.value ?? 'recommended') as TrackSort
  const genre = first(params.genre)
  const mood = first(params.mood)
  const query = first(params.q) ?? ''
  const page = Math.max(1, Number.parseInt(first(params.page) ?? '1', 10) || 1)

  const result = await listTracks(actor, {
    query,
    sort,
    filters: {
      ...(genre ? { genres: [genre] } : {}),
      ...(mood ? { moods: [mood] } : {}),
    },
    limit: PAGE_SIZE,
    offset: (page - 1) * PAGE_SIZE,
  })

  // Artwork and previews are resolved in one batch rather than per card.
  const previewByTrack = await db.track.findMany({
    where: { id: { in: result.items.map((t) => t.id) } },
    select: { id: true, previewAssetId: true, waveformPeaks: true },
  })
  const previewMap = new Map(previewByTrack.map((t) => [t.id, t]))

  const urls = await resolveAssetUrls([
    ...result.items.map((t) => t.artworkAssetId),
    ...previewByTrack.map((t) => t.previewAssetId),
  ])

  const motionByTrack = await resolveTrackMotion(result.items.map((t) => t.id))

  const cheapestOptions = await cheapestLicenceOptionIds(result.items.map((t) => t.id))

  const tracks: BeatCardTrack[] = result.items.flatMap((track) => {
    const extra = previewMap.get(track.id)
    const previewUrl = extra?.previewAssetId ? urls.get(extra.previewAssetId) : undefined
    // A track with no playable preview is not shown in the marketplace grid;
    // a card whose play button cannot work would be a dead control.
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
      waveformPeaks: Array.isArray(extra?.waveformPeaks)
        ? (extra.waveformPeaks as number[])
        : null,
      fromPriceMinor: track.fromPriceMinor,
      currency: track.currency ?? 'EUR',
      bpm: track.bpm,
      musicalKey: track.musicalKey,
      genre: track.genre,
      mood: track.mood,
      playCount: track.playCount,
      saveCount: track.saveCount,
      cheapestOptionId: cheapestOptions.get(track.id) ?? null,
    }]
  })

  const genres = await db.track.findMany({
    where: { status: 'PUBLISHED', genre: { not: null } },
    select: { genre: true },
    distinct: ['genre'],
    orderBy: { genre: 'asc' },
  })

  const buildHref = (overrides: Record<string, string | undefined>): string => {
    const next = new URLSearchParams()
    for (const [key, value] of Object.entries({ q: query, genre, mood, sort, ...overrides })) {
      if (value && value !== 'recommended') next.set(key, value)
    }
    const qs = next.toString()
    return qs ? `/beats?${qs}` : '/beats'
  }

  return (
    <main id="main" className="shell-wide py-8">
      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl" style={{ color: 'var(--text-primary)' }}>
          {t.browse.beatsTitle}
        </h1>
        <p className="mt-1 text-sm" style={{ color: 'var(--text-secondary)' }}>
          {t.browse.beatsBlurb}
        </p>
      </header>

      <div className="scroll-x mb-4 flex gap-2 pb-1">
        <FilterChip href={buildHref({ genre: undefined })} active={!genre}>
          {t.browse.allGenres}
        </FilterChip>
        {genres.map(({ genre: value }) =>
          value ? (
            <FilterChip key={value} href={buildHref({ genre: value, page: undefined })} active={genre === value}>
              {value}
            </FilterChip>
          ) : null,
        )}
      </div>

      <div className="scroll-x mb-6 flex gap-2 pb-1">
        {SORTS.map((option) => (
          <FilterChip
            key={option.value}
            href={buildHref({ sort: option.value, page: undefined })}
            active={sort === option.value}
          >
            {option.label}
          </FilterChip>
        ))}
      </div>

      {tracks.length === 0 ? (
        <div
          className="rounded-[var(--radius-card)] border p-12 text-center"
          style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
        >
          <p className="font-medium" style={{ color: 'var(--text-primary)' }}>
            Nothing matches. Your taste is too specific.
          </p>
          <p className="mt-1 text-sm">Loosen a filter and try being less fussy.</p>
          <Link href="/beats" className="mt-4 inline-block text-sm underline" style={{ color: 'var(--accent)' }}>
            Clear filters
          </Link>
        </div>
      ) : (
        <BeatGrid tracks={tracks} isSignedIn={actor !== null} />
      )}

      {(page > 1 || result.hasMore) && (
        <nav className="mt-8 flex items-center justify-center gap-3" aria-label="Pagination">
          {page > 1 ? (
            <Link
              href={buildHref({ page: String(page - 1) })}
              className="rounded-[var(--radius-control)] border px-4 py-2 text-sm"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
            >
              Previous
            </Link>
          ) : null}
          <span className="text-sm tabular-nums" style={{ color: 'var(--text-muted)' }}>
            Page {page}
          </span>
          {result.hasMore ? (
            <Link
              href={buildHref({ page: String(page + 1) })}
              className="rounded-[var(--radius-control)] border px-4 py-2 text-sm"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
            >
              Next
            </Link>
          ) : null}
        </nav>
      )}
    </main>
  )
}

function FilterChip({
  href,
  active,
  children,
}: {
  href: string
  active: boolean
  children: React.ReactNode
}) {
  return (
    <Link
      href={href}
      className="inline-flex min-h-11 shrink-0 items-center rounded-full border px-4 text-xs font-medium whitespace-nowrap transition-colors"
      style={{
        borderColor: active ? 'var(--accent)' : 'var(--border-subtle)',
        backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
        color: active ? 'var(--accent)' : 'var(--text-secondary)',
      }}
    >
      {children}
    </Link>
  )
}
