import Link from 'next/link'
import { CalendarDays, MapPin, Ticket, Users } from 'lucide-react'
import type { EventListItem } from '@/server/services/event-service'
import type { Dictionary } from '@/lib/i18n/dictionaries/en'
import { Badge } from '@/components/ui'
import { eventKindLabels, formatEventWhen, formatDoorPrice } from '@/lib/events'

/**
 * One night, as a card.
 *
 * The date is the loudest thing on it, not the title. Someone reading a
 * listing of gigs is answering "can I go to this?" before "what is this?", and
 * that question is a date and a city — so those are set in the display face and
 * the title sits underneath at body weight.
 *
 * A cancelled night stays on the listing rather than disappearing. People
 * marked themselves interested on the strength of it, and the page that told
 * them about it is the only place that can tell them it is off.
 *
 * The dictionary is passed in rather than read here: this renders inside three
 * different pages, and a server component that fetched its own copy would be a
 * second cookie read per card.
 */
export function EventCard({ event, t }: { event: EventListItem; t: Dictionary }) {
  const cancelled = event.status === 'CANCELLED'
  const { day, month, time } = formatEventWhen(event.startsAt)
  const kinds = eventKindLabels(t)

  return (
    <Link
      href={`/events/${event.slug}`}
      className="group flex gap-4 rounded-[var(--radius-card)] border p-4 transition-colors hover:border-[var(--border-strong)]"
      style={{
        borderColor: 'var(--border-subtle)',
        backgroundColor: 'var(--surface-raised)',
        opacity: cancelled ? 0.72 : 1,
      }}
    >
      {/* The date block. A calendar tear-off rather than a line of text: it is
          scanned down a column of twenty of these, and a shape is scanned
          faster than a sentence. */}
      <span
        className="flex size-16 shrink-0 flex-col items-center justify-center rounded-[var(--radius-card)] border tabular-nums"
        style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-inset)' }}
      >
        <span
          className="font-nav text-[10px] font-semibold tracking-[0.18em] uppercase"
          style={{ color: 'var(--accent)' }}
        >
          {month}
        </span>
        <span className="text-xl leading-none font-semibold" style={{ color: 'var(--text-primary)' }}>
          {day}
        </span>
      </span>

      <span className="min-w-0 flex-1">
        <span className="mb-1 flex flex-wrap items-center gap-1.5">
          {event.official ? <Badge label="RORO" tone="accent" size="sm" /> : null}
          <Badge label={kinds[event.kind]} size="sm" />
          {cancelled ? <Badge label={t.events.cancelledBadge} tone="danger" size="sm" /> : null}
        </span>

        <span
          className="block truncate font-medium"
          style={{
            color: 'var(--text-primary)',
            textDecoration: cancelled ? 'line-through' : undefined,
          }}
        >
          {event.title}
        </span>

        <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs" style={{ color: 'var(--text-muted)' }}>
          <span className="inline-flex items-center gap-1">
            <CalendarDays className="size-3.5" aria-hidden />
            {time}
          </span>
          <span className="inline-flex items-center gap-1">
            <MapPin className="size-3.5" aria-hidden />
            {event.venueName}, {event.city}
          </span>
          <span className="inline-flex items-center gap-1">
            <Ticket className="size-3.5" aria-hidden />
            {formatDoorPrice(event.doorPriceMinor, event.currency, t)}
          </span>
          {event.interestCount > 0 ? (
            <span className="inline-flex items-center gap-1">
              <Users className="size-3.5" aria-hidden />
              {event.interestCount}
            </span>
          ) : null}
        </span>

        {event.lineup.length > 0 ? (
          <span className="mt-1.5 block truncate text-xs" style={{ color: 'var(--text-secondary)' }}>
            {event.lineup.map((slot) => slot.billedAs).join(' · ')}
          </span>
        ) : null}
      </span>
    </Link>
  )
}
