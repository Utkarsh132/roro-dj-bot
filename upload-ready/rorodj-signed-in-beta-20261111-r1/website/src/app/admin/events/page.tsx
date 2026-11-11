import Link from 'next/link'
import type { Metadata } from 'next'
import type { EventStatus } from '@/generated/prisma'
import { db } from '@/lib/db'
import { EmptyState } from '@/components/ui'
import { PageHeader, Panel, SectionNav, Shell, first } from '@/components/dashboard/shell'
import { EVENT_KIND_LABELS, formatEventDateLong } from '@/lib/events'
import { reviewEventAction } from '@/app/actions/events'
import { adminNav, staffGate } from '../guard'

export const metadata: Metadata = {
  title: 'Event queue',
  description: 'Member-submitted events awaiting review.',
}

export const dynamic = 'force-dynamic'

const STATUSES: EventStatus[] = ['PENDING', 'PUBLISHED', 'REJECTED', 'CANCELLED', 'DRAFT']

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

/**
 * The event review queue.
 *
 * This is the half of the submission flow that was missing: `/events/new` put
 * members' events into PENDING and nothing could ever take them out again, so
 * every submission was silently invisible forever. A queue nobody can work is
 * worse than no queue — from the outside it is indistinguishable from the
 * submission having been thrown away.
 *
 * Defaults to PENDING because that is the only status with work attached.
 */
export default async function AdminEventsPage({ searchParams }: PageProps) {
  const gate = await staffGate('Event queue')
  if (!gate.ok) return gate.refusal

  const params = await searchParams
  const statusParam = first(params.status)
  const status: EventStatus = STATUSES.includes(statusParam as EventStatus)
    ? (statusParam as EventStatus)
    : 'PENDING'

  const [events, counts] = await Promise.all([
    db.event.findMany({
      where: { status, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: {
        id: true,
        slug: true,
        title: true,
        kind: true,
        status: true,
        official: true,
        startsAt: true,
        venueName: true,
        city: true,
        ticketUrl: true,
        description: true,
        moderationNote: true,
        createdAt: true,
        host: { select: { handle: true, displayName: true } },
        lineup: { orderBy: { position: 'asc' }, select: { billedAs: true } },
      },
    }),
    db.event.groupBy({ by: ['status'], _count: { status: true }, where: { deletedAt: null } }),
  ])

  const countFor = (value: EventStatus): number =>
    counts.find((row) => row.status === value)?._count.status ?? 0

  return (
    <Shell>
      <PageHeader title="Event queue" />
      <SectionNav items={adminNav()} current="events" />

      <div className="mb-4 flex flex-wrap gap-2">
        {STATUSES.map((value) => (
          <Link
            key={value}
            href={`/admin/events?status=${value}`}
            className="rounded-[var(--radius-pill)] border px-3 py-1.5 text-xs font-medium"
            style={{
              borderColor: status === value ? 'var(--accent)' : 'var(--border-subtle)',
              color: status === value ? 'var(--accent)' : 'var(--text-secondary)',
            }}
          >
            {value} ({countFor(value)})
          </Link>
        ))}
      </div>

      {events.length === 0 ? (
        <EmptyState
          title={`Nothing ${status.toLowerCase()}`}
          description="Member submissions land here before they reach the public listing."
        />
      ) : (
        <div className="flex flex-col gap-4">
          {events.map((event) => (
            <Panel key={event.id} title={event.title}>
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                {EVENT_KIND_LABELS[event.kind]}
                {event.official ? ' · RORO' : ''}
              </p>

              <p className="mt-1 text-sm" style={{ color: 'var(--text-secondary)' }}>
                {formatEventDateLong(event.startsAt)} · {event.venueName}, {event.city}
              </p>

              <p className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>
                Submitted by{' '}
                <Link href={`/u/${event.host.handle}`} className="underline">
                  {event.host.displayName}
                </Link>
                {event.lineup.length > 0
                  ? ` · line-up: ${event.lineup.map((s) => s.billedAs).join(', ')}`
                  : ''}
              </p>

              {/* The ticket link is the single most abusable field on the form
                  — it is an outbound URL a stranger chose. Shown in full, as
                  text, so a reviewer reads where it actually goes rather than
                  trusting link text. Deliberately not clickable here. */}
              {event.ticketUrl ? (
                <p className="mt-2 font-mono text-xs break-all" style={{ color: 'var(--text-muted)' }}>
                  tickets → {event.ticketUrl}
                </p>
              ) : null}

              <p
                className="mt-3 max-h-40 overflow-y-auto text-sm whitespace-pre-wrap"
                style={{ color: 'var(--text-secondary)' }}
              >
                {event.description}
              </p>

              {event.moderationNote ? (
                <p className="mt-2 text-xs" style={{ color: 'var(--text-muted)' }}>
                  Previous note: {event.moderationNote}
                </p>
              ) : null}

              {status === 'PENDING' || status === 'REJECTED' ? (
                <form action={reviewEventAction} className="mt-4 flex flex-wrap items-center gap-2">
                  <input type="hidden" name="eventId" value={event.id} />
                  <input
                    name="note"
                    placeholder="Reason (required to turn down)"
                    className="min-w-56 flex-1 rounded-[var(--radius-card)] border px-3 py-1.5 text-sm"
                    style={{
                      borderColor: 'var(--border-subtle)',
                      backgroundColor: 'var(--surface-inset)',
                      color: 'var(--text-primary)',
                    }}
                  />
                  <button
                    type="submit"
                    name="decision"
                    value="approve"
                    className="rounded-[var(--radius-pill)] px-4 py-1.5 text-sm font-semibold"
                    style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
                  >
                    Publish
                  </button>
                  <button
                    type="submit"
                    name="decision"
                    value="reject"
                    className="rounded-[var(--radius-pill)] border px-4 py-1.5 text-sm font-semibold"
                    style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}
                  >
                    Turn down
                  </button>
                  <Link
                    href={`/events/${event.slug}`}
                    className="text-xs underline"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    Preview
                  </Link>
                </form>
              ) : (
                <Link
                  href={`/events/${event.slug}`}
                  className="mt-3 inline-block text-xs underline"
                  style={{ color: 'var(--text-muted)' }}
                >
                  View
                </Link>
              )}
            </Panel>
          ))}
        </div>
      )}
    </Shell>
  )
}
