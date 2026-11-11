import Link from 'next/link'
import type { Metadata } from 'next'
import { FileText, Heart, ListMusic, LogIn, Music4, Search, Users } from 'lucide-react'
import { getCurrentUser } from '@/lib/auth'
import { resolveAssetUrls } from '@/lib/asset-url'
import { db } from '@/lib/db'
import type { Currency } from '@/lib/money'
import {
  LIBRARY_SECTIONS,
  listLibrary,
  type LibraryPurchase,
  type LibraryResult,
  type LibrarySection,
  type LibraryTrackEntry,
} from '@/server/services/collection-service'
import { Badge, EmptyState, Input, Price, Unavailable } from '@/components/ui'

export const metadata: Metadata = {
  title: 'Library',
  description: 'Everything you have saved, bought and licensed on RORO.',
}

export const dynamic = 'force-dynamic'

const SECTION_LABELS: Record<LibrarySection, string> = {
  saved: 'Saved tracks',
  purchased: 'Purchased',
  licences: 'Licences',
  collections: 'Collections',
  producers: 'Producers',
}

interface PageProps {
  // Section and search live in the URL so a filtered library is shareable and
  // the back button walks the tabs, exactly as on /beats.
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

export default async function LibraryPage({ searchParams }: PageProps) {
  const params = await searchParams
  const actor = await getCurrentUser()

  if (!actor) {
    return (
      <Shell>
        <div
          className="rounded-[var(--radius-card)] border"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
        >
          <EmptyState
            icon={<LogIn aria-hidden="true" className="size-6" style={{ color: 'var(--text-muted)' }} />}
            title="Sign in to see your library"
            description="Saved tracks, purchases, licences, collections and the producers you follow all live on your account."
            action={
              <Link
                href="/signin"
                className="inline-flex h-10 items-center rounded-[var(--radius-control)] px-4 text-sm font-semibold"
                style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
              >
                Sign in
              </Link>
            }
            secondaryAction={
              <Link href="/beats" className="text-sm underline" style={{ color: 'var(--accent)' }}>
                Browse beats instead
              </Link>
            }
          />
        </div>
      </Shell>
    )
  }

  const sectionParam = first(params.section)
  const section: LibrarySection = LIBRARY_SECTIONS.includes(sectionParam as LibrarySection)
    ? (sectionParam as LibrarySection)
    : 'saved'
  const query = first(params.q)?.trim() ?? ''
  const genre = first(params.genre)?.trim() ?? ''

  // Every section is read so the tab counts describe the same filtered set as
  // the rows — a count that ignored the search would be misleading.
  const library = await listLibrary(actor, {
    ...(query ? { query } : {}),
    ...(genre ? { filters: { genre } } : {}),
  })

  const urls = await resolveAssetUrls([
    ...library.savedTracks.map((entry) => entry.artworkAssetId),
    ...library.purchasedTracks.map((entry) => entry.artworkAssetId),
  ])
  const licenceTracks = await licenceTrackMap(library)

  const buildHref = (overrides: Record<string, string | undefined>): string => {
    const next = new URLSearchParams()
    for (const [key, value] of Object.entries({ q: query, genre, section, ...overrides })) {
      if (value) next.set(key, value)
    }
    const qs = next.toString()
    return qs ? `/app/library?${qs}` : '/app/library'
  }

  return (
    <Shell>
      <form method="get" action="/app/library" className="mb-4 flex flex-wrap items-center gap-2" role="search">
        {/* The section rides along so searching does not throw you back to the first tab. */}
        <input type="hidden" name="section" value={section} />
        {genre ? <input type="hidden" name="genre" value={genre} /> : null}
        <label htmlFor="library-search" className="sr-only">
          Search your library
        </label>
        <div className="min-w-0 flex-1 sm:max-w-sm">
          <Input
            id="library-search"
            type="search"
            name="q"
            defaultValue={query}
            placeholder="Search by title, producer or handle"
            leadingIcon={<Search aria-hidden="true" className="size-4" />}
          />
        </div>
        <button
          type="submit"
          className="inline-flex h-10 shrink-0 items-center rounded-[var(--radius-control)] border px-4 text-sm font-semibold"
          style={{ borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
        >
          Search
        </button>
        {query || genre ? (
          <Link
            href={`/app/library?section=${section}`}
            className="text-sm underline"
            style={{ color: 'var(--accent)' }}
          >
            Clear
          </Link>
        ) : null}
      </form>

      <nav aria-label="Library sections" className="scroll-x mb-6 flex gap-2 pb-1">
        {LIBRARY_SECTIONS.map((value) => (
          <Link
            key={value}
            href={buildHref({ section: value })}
            aria-current={section === value ? 'page' : undefined}
            className="shrink-0 rounded-full border px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors"
            style={{
              borderColor: section === value ? 'var(--accent)' : 'var(--border-subtle)',
              backgroundColor: section === value ? 'var(--accent-soft)' : 'transparent',
              color: section === value ? 'var(--accent)' : 'var(--text-secondary)',
            }}
          >
            {SECTION_LABELS[value]}{' '}
            <span className="tabular-nums" style={{ color: 'var(--text-muted)' }}>
              {library.counts[value]}
            </span>
          </Link>
        ))}
      </nav>

      {section === 'saved' ? <SavedSection entries={library.savedTracks} urls={urls} /> : null}
      {section === 'purchased' ? <PurchasedSection entries={library.purchasedTracks} urls={urls} /> : null}
      {section === 'licences' ? <LicencesSection library={library} tracks={licenceTracks} /> : null}
      {section === 'collections' ? <CollectionsSection library={library} /> : null}
      {section === 'producers' ? <ProducersSection library={library} /> : null}
    </Shell>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main id="main" className="shell-mid py-8">
      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl" style={{ color: 'var(--text-primary)' }}>
          Your library
        </h1>
        <p className="mt-1 text-sm" style={{ color: 'var(--text-secondary)' }}>
          Saves, purchases, licences, collections and the producers you keep an eye on.
        </p>
      </header>
      {children}
    </main>
  )
}

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

function SavedSection({ entries, urls }: { entries: LibraryTrackEntry[]; urls: Map<string, string> }) {
  if (entries.length === 0) {
    return (
      <SectionEmpty
        icon={<Heart aria-hidden="true" className="size-6" style={{ color: 'var(--text-muted)' }} />}
        title="No saved tracks"
        description="Tracks you save while browsing show up here."
      />
    )
  }

  return (
    <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {entries.map((entry) => (
        <TrackRow
          key={entry.trackId}
          entry={entry}
          artworkUrl={entry.artworkAssetId ? (urls.get(entry.artworkAssetId) ?? null) : null}
        />
      ))}
    </ul>
  )
}

function PurchasedSection({
  entries,
  urls,
}: {
  entries: LibraryPurchase[]
  urls: Map<string, string>
}) {
  if (entries.length === 0) {
    return (
      <SectionEmpty
        icon={<Music4 aria-hidden="true" className="size-6" style={{ color: 'var(--text-muted)' }} />}
        title="Nothing purchased yet"
        description="Tracks you license appear here once the order is paid."
      />
    )
  }

  return (
    <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {entries.map((entry) => (
        <TrackRow
          key={`${entry.orderId}-${entry.trackId}-${entry.licenceId ?? 'none'}`}
          entry={entry}
          artworkUrl={entry.artworkAssetId ? (urls.get(entry.artworkAssetId) ?? null) : null}
          meta={
            <div className="flex flex-wrap items-center gap-1.5">
              {entry.tierName ? <Badge label={entry.tierName} tone="accent" size="sm" /> : null}
              <span className="text-xs tabular-nums" style={{ color: 'var(--text-muted)' }}>
                Order {entry.orderNumber}
              </span>
            </div>
          }
        />
      ))}
    </ul>
  )
}

function LicencesSection({
  library,
  tracks,
}: {
  library: LibraryResult
  tracks: Map<string, { title: string; slug: string }>
}) {
  if (library.licences.length === 0) {
    return (
      <SectionEmpty
        icon={<FileText aria-hidden="true" className="size-6" style={{ color: 'var(--text-muted)' }} />}
        title="No licences issued to you"
        description="A licence is issued automatically when an order for a track is paid."
      />
    )
  }

  return (
    <ul className="flex flex-col gap-3">
      {library.licences.map((licence) => {
        const track = tracks.get(licence.trackId)
        return (
          <li
            key={licence.id}
            className="flex flex-col gap-3 rounded-[var(--radius-card)] border p-4 sm:flex-row sm:items-start sm:justify-between"
            style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
          >
            <div className="min-w-0">
              <p className="text-sm font-semibold break-words" style={{ color: 'var(--text-primary)' }}>
                {track ? (
                  <Link href={`/beats/${track.slug}`} className="hover:underline">
                    {track.title}
                  </Link>
                ) : (
                  'Licensed track'
                )}
              </p>
              <p className="mt-0.5 text-xs tabular-nums break-all" style={{ color: 'var(--text-secondary)' }}>
                {licence.number}
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <Badge
                  label={licence.status.toLowerCase()}
                  tone={licence.status === 'ACTIVE' ? 'success' : 'warning'}
                  size="sm"
                />
                <Price
                  amountMinor={licence.priceMinor}
                  currency={licence.currency as Currency}
                  size="sm"
                  tone="muted"
                  freeLabel={null}
                />
              </div>
            </div>

            {/* No licence detail route exists yet, so the link that would open the
                document and its rights record is suppressed rather than faked. */}
            <Unavailable
              label="View licence"
              reason="The licence document and its rights record are not viewable in the app yet."
              variant="inline"
              className="shrink-0"
            >
              <span
                className="inline-flex h-9 items-center rounded-[var(--radius-control)] border px-3 text-xs font-semibold"
                style={{ borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
              >
                View licence &amp; rights record
              </span>
            </Unavailable>
          </li>
        )
      })}
    </ul>
  )
}

function CollectionsSection({ library }: { library: LibraryResult }) {
  if (library.collections.length === 0) {
    return (
      <SectionEmpty
        icon={<ListMusic aria-hidden="true" className="size-6" style={{ color: 'var(--text-muted)' }} />}
        title="No collections"
        description="Collections group tracks you want to keep together — for a project, a client or a mood."
      />
    )
  }

  return (
    <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {library.collections.map((collection) => (
        <li
          key={collection.id}
          className="flex flex-col gap-2 rounded-[var(--radius-card)] border p-4"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
        >
          <div className="flex items-start justify-between gap-2">
            <p className="min-w-0 text-sm font-semibold break-words" style={{ color: 'var(--text-primary)' }}>
              {collection.name}
            </p>
            <Badge label={collection.isPublic ? 'Public' : 'Private'} tone="neutral" size="sm" />
          </div>
          {collection.description ? (
            <p className="text-xs break-words" style={{ color: 'var(--text-secondary)' }}>
              {collection.description}
            </p>
          ) : null}
          <p className="text-xs tabular-nums" style={{ color: 'var(--text-muted)' }}>
            {collection.itemCount} {collection.itemCount === 1 ? 'track' : 'tracks'}
          </p>

          {/* A collection detail page has not been built, so opening one is off. */}
          <Unavailable
            label="Open collection"
            reason="The collection page is still being built; the tracks inside are safe."
            variant="inline"
          >
            <span
              className="inline-flex h-9 items-center rounded-[var(--radius-control)] border px-3 text-xs font-semibold"
              style={{ borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
            >
              Open
            </span>
          </Unavailable>
        </li>
      ))}
    </ul>
  )
}

function ProducersSection({ library }: { library: LibraryResult }) {
  if (library.savedProducers.length === 0) {
    return (
      <SectionEmpty
        icon={<Users aria-hidden="true" className="size-6" style={{ color: 'var(--text-muted)' }} />}
        title="No saved producers"
        description="Save a producer to keep their catalogue one click away."
      />
    )
  }

  return (
    <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {library.savedProducers.map((producer) => (
        <li
          key={producer.producerId}
          className="flex flex-col gap-1 rounded-[var(--radius-card)] border p-4"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
        >
          <Link
            href={`/u/${producer.handle}`}
            className="text-sm font-semibold break-words hover:underline"
            style={{ color: 'var(--text-primary)' }}
          >
            {producer.displayName}
          </Link>
          <span className="text-xs break-all" style={{ color: 'var(--text-secondary)' }}>
            @{producer.handle}
          </span>
          {producer.note ? (
            <p className="mt-1 text-xs break-words" style={{ color: 'var(--text-muted)' }}>
              {producer.note}
            </p>
          ) : null}
        </li>
      ))}
    </ul>
  )
}

// ---------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------

function TrackRow({
  entry,
  artworkUrl,
  meta,
}: {
  entry: LibraryTrackEntry
  artworkUrl: string | null
  meta?: React.ReactNode
}) {
  return (
    <li
      className="flex gap-3 rounded-[var(--radius-card)] border p-3"
      style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
    >
      <div
        className="flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-[var(--radius-control)]"
        style={{ backgroundColor: 'var(--surface-inset)' }}
      >
        {artworkUrl ? (
          <img src={artworkUrl} alt="" loading="lazy" className="size-full object-cover" />
        ) : (
          <Music4 aria-hidden="true" className="size-5" style={{ color: 'var(--text-muted)' }} />
        )}
      </div>

      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <Link
          href={`/beats/${entry.slug}`}
          className="text-sm font-semibold break-words hover:underline"
          style={{ color: 'var(--text-primary)' }}
        >
          {entry.title}
        </Link>
        <Link
          href={`/u/${entry.producer.handle}`}
          className="text-xs break-all hover:underline"
          style={{ color: 'var(--text-secondary)' }}
        >
          {entry.producer.displayName}
        </Link>
        {entry.genre || entry.bpm ? (
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {[entry.genre, entry.bpm ? `${entry.bpm} BPM` : null, entry.musicalKey]
              .filter(Boolean)
              .join(' · ')}
          </p>
        ) : null}
        {meta}
      </div>
    </li>
  )
}

function SectionEmpty({
  icon,
  title,
  description,
}: {
  icon: React.ReactNode
  title: string
  description: string
}) {
  return (
    <div
      className="rounded-[var(--radius-card)] border"
      style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
    >
      <EmptyState icon={icon} title={title} description={description} />
    </div>
  )
}

/** Titles for the tracks the licences point at, in one query. */
async function licenceTrackMap(
  library: LibraryResult,
): Promise<Map<string, { title: string; slug: string }>> {
  const trackIds = [...new Set(library.licences.map((licence) => licence.trackId))]
  if (trackIds.length === 0) return new Map()

  const tracks = await db.track.findMany({
    where: { id: { in: trackIds } },
    select: { id: true, title: true, slug: true },
  })
  return new Map(tracks.map((track) => [track.id, { title: track.title, slug: track.slug }]))
}
