import Link from 'next/link'
import type { Metadata } from 'next'
import { getCurrentUser } from '@/lib/auth'
import { getDictionary } from '@/lib/i18n/server'
import type { Dictionary } from '@/lib/i18n/dictionaries/en'
import { formatMoneyCompact, type Currency } from '@/lib/money'
import { search, type SearchEntityType, type SearchHit } from '@/server/services/search-service'
import { discoverMedia } from '@/server/services/feed-service'
import { resolveAssetUrls } from '@/lib/asset-url'
import { MediaGrid, type MediaGridItem } from '@/components/discover/media-grid'

export const metadata: Metadata = {
  title: 'Search',
  // Canonical without the query string, on purpose. Every `?q=` is a distinct
  // URL and none of them is a page worth indexing separately — collapsing them
  // onto the bare route is what stops a search box generating unbounded
  // near-duplicate URLs. It also overrides the root layout's inherited
  // `canonical: '/'`, which would otherwise point this page at the home page.
  alternates: { canonical: '/search' },
}

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

/** Built per request rather than as a module constant, which is evaluated once
 *  at import and cannot follow the locale. */
function tabsFor(t: Dictionary['browse']) {
  return [
    { value: 'all', label: t.searchAll },
    { value: 'BEAT', label: t.searchBeats },
    { value: 'PERSON', label: t.searchProducers },
    { value: 'SERVICE', label: t.searchServices },
  ] as const
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

export default async function SearchPage({ searchParams }: PageProps) {
  const t = await getDictionary()
  const TABS = tabsFor(t.browse)
  const params = await searchParams
  const query = (first(params.q) ?? '').trim()
  const tab = first(params.type) ?? 'all'
  const actor = await getCurrentUser()

  const types: SearchEntityType[] | undefined =
    tab === 'all' ? undefined : [tab as SearchEntityType]

  // Two characters is the same floor the autocomplete endpoint uses; below it
  // the index match degenerates to "everything".
  const results = query.length >= 2 ? await search(query, { types, limit: 40 }) : null

  // With no query, the page becomes a browse surface rather than an empty box.
  // Loaded only in that case: it is wasted work the moment there is a query,
  // and the results below are what the visitor asked for.
  let gridItems: MediaGridItem[] = []
  if (!results) {
    const media = await discoverMedia(actor, { limit: 36 })
    const urls = await resolveAssetUrls(media.map((item) => item.assetId))
    gridItems = media.flatMap<MediaGridItem>((item) => {
      const url = urls.get(item.assetId)
      // An asset that did not resolve is one that is not public or not ready.
      // Dropping the tile is correct — a broken image in a grid reads as a
      // broken site, and a placeholder for private media would advertise that
      // it exists. flatMap rather than map+filter so the narrowing is the
      // return type rather than a predicate that has to restate the shape.
      if (!url) return []
      return [
        {
          postId: item.postId,
          url,
          authorHandle: item.authorHandle,
          authorName: item.authorName,
          caption: item.caption,
          mediaCount: item.mediaCount,
        },
      ]
    })
  }

  const beats = results?.hits.filter((hit): hit is Extract<SearchHit, { entityType: 'BEAT' }> => hit.entityType === 'BEAT') ?? []
  const people = results?.hits.filter((hit): hit is Extract<SearchHit, { entityType: 'PERSON' }> => hit.entityType === 'PERSON') ?? []
  const services = results?.hits.filter((hit): hit is Extract<SearchHit, { entityType: 'SERVICE' }> => hit.entityType === 'SERVICE') ?? []

  return (
    <main id="main" className="mx-auto w-full max-w-4xl px-4 py-8 sm:px-6">
      <h1 className="text-2xl font-semibold tracking-tight" style={{ color: 'var(--text-primary)' }}>
        Search
      </h1>

      <form action="/search" className="mt-4 flex flex-wrap gap-2">
        <label htmlFor="search-q" className="visually-hidden">
          Search RORO
        </label>
        <input
          id="search-q"
          name="q"
          type="search"
          defaultValue={query}
          placeholder={t.browse.searchPlaceholder}
          className="h-11 min-w-0 flex-1 rounded-[var(--radius-control)] border px-3 text-sm outline-none"
          style={{
            borderColor: 'var(--border-subtle)',
            backgroundColor: 'var(--surface-base)',
            color: 'var(--text-primary)',
          }}
        />
        <input type="hidden" name="type" value={tab} />
        <button
          type="submit"
          className="h-11 rounded-[var(--radius-control)] px-5 text-sm font-semibold"
          style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
        >
          Search
        </button>
      </form>

      <div className="scroll-x mt-4 flex gap-2 pb-1">
        {TABS.map((option) => (
          <Link
            key={option.value}
            href={`/search?q=${encodeURIComponent(query)}&type=${option.value}`}
            className="shrink-0 rounded-full border px-3 py-1.5 text-xs font-medium"
            style={{
              borderColor: tab === option.value ? 'var(--accent)' : 'var(--border-subtle)',
              backgroundColor: tab === option.value ? 'var(--accent-soft)' : 'transparent',
              color: tab === option.value ? 'var(--accent)' : 'var(--text-secondary)',
            }}
          >
            {option.label}
          </Link>
        ))}
      </div>

      {query.length < 2 ? (
        gridItems.length > 0 ? (
          <div className="mt-6">
            <h2 className="mb-3 font-mono text-[11px] tracking-[0.18em] uppercase" style={{ color: 'color-mix(in oklab, var(--accent) 55%, var(--text-muted))' }}>
              {t.browse.happeningNow}
            </h2>
            <MediaGrid items={gridItems} />
          </div>
        ) : (
          <p className="mt-8 text-sm" style={{ color: 'var(--text-muted)' }}>
            {t.browse.searchPrompt}
          </p>
        )
      ) : results && results.hits.length === 0 ? (
        <p className="mt-8 text-sm" style={{ color: 'var(--text-muted)' }}>
          Nothing matches “{query}”.
        </p>
      ) : (
        <div className="mt-8 flex flex-col gap-8">
          <Section title={t.browse.searchBeats} count={beats.length}>
            {beats.map((hit) => (
              <Row
                key={hit.id}
                href={`/beats/${hit.slug}`}
                title={hit.title}
                subtitle={[hit.producer.displayName, hit.genre, hit.bpm ? `${hit.bpm} BPM` : null]
                  .filter(Boolean)
                  .join(' · ')}
                trailing={
                  hit.fromPriceMinor !== null
                    ? formatMoneyCompact(hit.fromPriceMinor, (hit.currency as Currency) || 'EUR')
                    : null
                }
              />
            ))}
          </Section>

          <Section title={t.browse.searchProducers} count={people.length}>
            {people.map((hit) => (
              <Row
                key={hit.id}
                href={`/u/${hit.handle}`}
                title={hit.displayName}
                subtitle={[hit.tagline, hit.location].filter(Boolean).join(' · ') || `@${hit.handle}`}
                trailing={`${hit.followerCount} followers`}
              />
            ))}
          </Section>

          <Section title={t.browse.searchServices} count={services.length}>
            {services.map((hit) => (
              <Row
                key={hit.id}
                href={`/u/${hit.provider.handle}`}
                title={hit.title}
                subtitle={[hit.provider.displayName, hit.category, `${hit.deliveryDays} days`]
                  .filter(Boolean)
                  .join(' · ')}
                trailing={formatMoneyCompact(hit.fromPriceMinor, (hit.currency as Currency) || 'EUR')}
              />
            ))}
          </Section>
        </div>
      )}

      {actor ? null : (
        <p className="mt-10 text-xs" style={{ color: 'var(--text-muted)' }}>
          <Link href="/signin" className="underline" style={{ color: 'var(--accent)' }}>
            Sign in
          </Link>{' '}
          to save what you find to your library.
        </p>
      )}
    </main>
  )
}

function Section({
  title,
  count,
  children,
}: {
  title: string
  count: number
  children: React.ReactNode
}) {
  if (count === 0) return null
  return (
    <section>
      <h2
        className="mb-3 text-xs font-semibold tracking-wide uppercase"
        style={{ color: 'var(--text-muted)' }}
      >
        {title} ({count})
      </h2>
      <ul className="flex flex-col gap-2">{children}</ul>
    </section>
  )
}

function Row({
  href,
  title,
  subtitle,
  trailing,
}: {
  href: string
  title: string
  subtitle: string
  trailing: string | null
}) {
  return (
    <li>
      <Link
        href={href}
        className="flex items-center justify-between gap-3 rounded-[var(--radius-card)] border p-3 transition-colors hover:border-[var(--border-strong)]"
        style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
      >
        <span className="min-w-0">
          <span className="block truncate text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
            {title}
          </span>
          <span className="block truncate text-xs" style={{ color: 'var(--text-muted)' }}>
            {subtitle}
          </span>
        </span>
        {trailing ? (
          <span className="shrink-0 text-xs font-semibold" style={{ color: 'var(--accent)' }}>
            {trailing}
          </span>
        ) : null}
      </Link>
    </li>
  )
}
