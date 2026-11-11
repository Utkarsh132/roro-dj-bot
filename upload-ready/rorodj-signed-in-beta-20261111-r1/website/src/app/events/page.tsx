import Link from 'next/link'
import type { Metadata } from 'next'
import { CalendarPlus } from 'lucide-react'
import type { EventKind } from '@/generated/prisma'
import { getCurrentUser } from '@/lib/auth'
import { getDictionary } from '@/lib/i18n/server'
import { listEvents, listEventsForHost } from '@/server/services/event-service'
import { eventKindLabels } from '@/lib/events'
import { EventCard } from '@/components/events/event-card'
import { EmptyState } from '@/components/ui'

export const metadata: Metadata = {
  title: 'Events',
  description:
    'Club nights, gigs, open decks and showcases from the German scene — posted by RORO and by the people running them.',
  // The root layout sets `canonical: '/'` and metadata is inherited, so a page
  // without this line tells a crawler it duplicates the home page.
  alternates: { canonical: '/events' },
}

export const dynamic = 'force-dynamic'

const KINDS: EventKind[] = [
  'CLUB_NIGHT',
  'CONCERT',
  'FESTIVAL',
  'OPEN_DECKS',
  'WORKSHOP',
  'LABEL_SHOWCASE',
  'LIVESTREAM',
]

interface PageProps {
  /** Filters live in the URL so a filtered view is shareable and back works. */
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

export default async function EventsPage({ searchParams }: PageProps) {
  const params = await searchParams
  const user = await getCurrentUser()
  const t = await getDictionary()
  const kinds = eventKindLabels(t)

  const cityParam = first(params.city)
  const kindParam = first(params.kind)
  const kind = KINDS.includes(kindParam as EventKind) ? (kindParam as EventKind) : undefined

  // Two queries rather than one filtered in memory: the RORO rail must show
  // RORO's next nights even when the reader has filtered the main list down to
  // one city, and slicing a filtered array would silently empty it.
  const [official, page, mine] = await Promise.all([
    listEvents({ officialOnly: true, limit: 4 }),
    listEvents({ city: cityParam, kind, limit: 40 }),
    // The submitter's own events, whatever their status. Without this, someone
    // who submits a night sees it vanish — it sits in PENDING, is absent from
    // the public list by design, and there is nothing anywhere that says so.
    user ? listEventsForHost(user) : Promise.resolve([]),
  ])

  const pendingMine = mine.filter((event) => event.status !== 'PUBLISHED')

  const hasFilter = Boolean(cityParam || kind)

  return (
    <main id="main" className="shell-wide py-8 sm:py-12">
      <div className="page-card">
        <header className="mb-8 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="display-lg" style={{ color: 'var(--text-primary)' }}>
              {t.events.title}
            </h1>
            <p className="mt-2 max-w-[60ch] text-sm" style={{ color: 'var(--text-secondary)' }}>
              {t.events.blurb}
            </p>
          </div>

          <Link
            href={user ? '/events/new' : '/signin?next=/events/new'}
            className="inline-flex shrink-0 items-center gap-2 rounded-[var(--radius-pill)] px-4 py-2 text-sm font-semibold"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
          >
            <CalendarPlus className="size-4" aria-hidden />
            {t.events.post}
          </Link>
        </header>

        {pendingMine.length > 0 ? (
          <section className="mb-10">
            <h2 className="display-lg mb-1" style={{ color: 'var(--text-primary)' }}>
              {t.events.yourSubmissions}
            </h2>
            <p className="mb-4 text-sm" style={{ color: 'var(--text-secondary)' }}>
              {t.events.yourSubmissionsNote}
            </p>
            <div className="flex flex-col gap-3">
              {pendingMine.map((event) => (
                <div key={event.id}>
                  <EventCard event={event} t={t} />
                  <p className="mt-1 ml-1 text-xs" style={{ color: 'var(--text-muted)' }}>
                    {t.events.status}:{' '}
                    {event.status === 'PENDING' ? t.events.statusPending : event.status.toLowerCase()}
                  </p>
                </div>
              ))}
            </div>
          </section>
        ) : null}

        {official.items.length > 0 ? (
          <section className="mb-10">
            <h2 className="display-lg mb-4" style={{ color: 'var(--text-primary)' }}>
              {t.events.comingSoon}
            </h2>
            <div className="card-grid gap-3" style={{ ['--card-min' as string]: '22rem' }}>
              {official.items.map((event) => (
                <EventCard key={event.id} event={event} t={t} />
              ))}
            </div>
          </section>
        ) : null}

        <section>
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <FilterChip href="/events" active={!hasFilter}>
              {t.events.everything}
            </FilterChip>
            {KINDS.map((value) => (
              <FilterChip
                key={value}
                href={`/events?kind=${value}`}
                active={kind === value}
              >
                {kinds[value]}
              </FilterChip>
            ))}
          </div>

          {page.items.length > 0 ? (
            <div className="flex flex-col gap-3">
              {page.items.map((event) => (
                <EventCard key={event.id} event={event} t={t} />
              ))}
            </div>
          ) : (
            <EmptyState
              title={t.events.emptyTitle}
              description={
                hasFilter ? t.events.emptyFiltered : t.events.emptyBody
              }
            />
          )}
        </section>
      </div>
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
      className="inline-flex min-h-11 items-center rounded-[var(--radius-pill)] border px-4 text-xs font-medium transition-colors"
      style={{
        borderColor: active ? 'var(--accent)' : 'var(--border-subtle)',
        backgroundColor: active ? 'color-mix(in oklab, var(--accent) 14%, transparent)' : 'var(--surface-raised)',
        color: active ? 'var(--accent)' : 'var(--text-secondary)',
      }}
    >
      {children}
    </Link>
  )
}
