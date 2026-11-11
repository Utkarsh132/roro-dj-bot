import Link from 'next/link'
import { notFound } from 'next/navigation'
import type { Metadata } from 'next'
import { CalendarDays, ExternalLink, MapPin, ShieldAlert, Ticket, Users } from 'lucide-react'
import { getCurrentUser } from '@/lib/auth'
import { getDictionary } from '@/lib/i18n/server'
import { getEventBySlug, isInterested } from '@/server/services/event-service'
import { eventKindLabels, formatDoorPrice, formatEventDateLong } from '@/lib/events'
import { Badge } from '@/components/ui'
import { InterestButton } from '@/components/events/interest-button'
import { cancelEventAction } from '@/app/actions/events'

interface PageProps {
  params: Promise<{ slug: string }>
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params
  const event = await getEventBySlug(slug, await getCurrentUser())
  if (!event) return { title: 'Event not found' }

  return {
    title: event.title,
    description: `${formatEventDateLong(event.startsAt)} · ${event.venueName}, ${event.city}`,
    alternates: { canonical: `/events/${event.slug}` },
    // Only a published night is worth a crawler's time; a draft or a pending
    // submission reaching an index would publish it ahead of the review step.
    robots: event.status === 'PUBLISHED' ? undefined : { index: false, follow: false },
  }
}

export const dynamic = 'force-dynamic'

export default async function EventPage({ params }: PageProps) {
  const { slug } = await params
  const user = await getCurrentUser()
  const t = await getDictionary()
  const event = await getEventBySlug(slug, user)
  if (!event) notFound()

  const interested = user ? await isInterested(user.id, event.id) : false
  const cancelled = event.status === 'CANCELLED'
  const isHost = user?.id === event.hostId

  return (
    <main id="main" className="shell py-8 sm:py-12">
      <div className="page-card">
        {/* Status banners, shown only to the people they concern. A pending
            submission looks identical to a live one otherwise, and its host
            has no way to tell whether anything happened. */}
        {isHost && event.status === 'PENDING' ? (
          <Notice tone="info">
            {t.events.pendingNotice}
          </Notice>
        ) : null}
        {isHost && event.status === 'REJECTED' ? (
          <Notice tone="warn">
            {t.events.rejectedNotice}{event.moderationNote ? ` ${event.moderationNote}` : ''}
          </Notice>
        ) : null}
        {cancelled ? <Notice tone="warn">{t.events.cancelledNotice}</Notice> : null}

        <div className="mb-3 flex flex-wrap items-center gap-1.5">
          {event.official ? <Badge label="RORO" tone="accent" /> : null}
          <Badge label={eventKindLabels(t)[event.kind]} />
          {event.ageRestriction ? <Badge label={event.ageRestriction} /> : null}
        </div>

        <h1
          className="display-lg"
          style={{
            color: 'var(--text-primary)',
            textDecoration: cancelled ? 'line-through' : undefined,
          }}
        >
          {event.title}
        </h1>

        <dl className="mt-6 grid gap-4 sm:grid-cols-2">
          <Fact icon={<CalendarDays className="size-4" aria-hidden />} label={t.events.when}>
            {formatEventDateLong(event.startsAt)}
            {event.endsAt ? ` – ${formatEventDateLong(event.endsAt)}` : ''}
          </Fact>
          <Fact icon={<MapPin className="size-4" aria-hidden />} label={t.events.where}>
            {event.venueName}
            <br />
            {event.addressLine ? (
              <>
                {event.addressLine}
                <br />
              </>
            ) : null}
            {event.city}
            {event.country !== 'DE' ? `, ${event.country}` : ''}
          </Fact>
          <Fact icon={<Ticket className="size-4" aria-hidden />} label={t.events.door}>
            {formatDoorPrice(event.doorPriceMinor, event.currency, t)}
          </Fact>
          <Fact icon={<Users className="size-4" aria-hidden />} label={t.events.interested}>
            {event.interestCount}
          </Fact>
        </dl>

        {/* Whitespace preserved: hosts write these as paragraphs and line
            breaks, and collapsing them turns a running order into a wall. */}
        <p
          className="mt-8 max-w-[70ch] text-sm whitespace-pre-wrap"
          style={{ color: 'var(--text-secondary)' }}
        >
          {event.description}
        </p>

        {event.lineup.length > 0 ? (
          <section className="mt-8">
            <h2 className="mb-3 text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              {t.events.lineup}
            </h2>
            <ul className="flex flex-col gap-2">
              {event.lineup.map((slot, index) => (
                <li
                  key={`${slot.billedAs}-${index}`}
                  className="flex items-baseline gap-2 text-sm"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  {/* A line-up name links to its RORO page only when the host
                      actually picked a member. Guessing from the name would
                      send readers to whoever happens to hold that handle. */}
                  {slot.user ? (
                    <Link
                      href={`/u/${slot.user.handle}`}
                      className="font-medium hover:underline"
                      style={{ color: 'var(--accent)' }}
                    >
                      {slot.billedAs}
                    </Link>
                  ) : (
                    <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                      {slot.billedAs}
                    </span>
                  )}
                  {slot.role ? <span className="text-xs">{slot.role}</span> : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <div className="mt-8 flex flex-wrap items-center gap-3">
          {event.ticketUrl && !cancelled ? (
            <a
              href={event.ticketUrl}
              // noopener/noreferrer because this is an outbound link to a site
              // RORO does not control; nofollow because a listing anyone can
              // submit to is otherwise a link farm within a month.
              target="_blank"
              rel="noopener noreferrer nofollow"
              className="inline-flex items-center gap-2 rounded-[var(--radius-pill)] px-5 py-2.5 text-sm font-semibold"
              style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
            >
              {t.events.tickets}
              <ExternalLink className="size-4" aria-hidden />
            </a>
          ) : null}

          {!cancelled ? (
            <InterestButton
              eventId={event.id}
              initialInterested={interested}
              initialCount={event.interestCount}
              signedIn={user != null}
            />
          ) : null}

          {/* Calling it off is the host's own control. It marks the night
              cancelled rather than deleting it, so everyone who marked
              themselves interested still finds the page and learns it is off
              — a row that vanishes just leaves them turning up. */}
          {isHost && !cancelled ? (
            <form action={cancelEventAction}>
              <input type="hidden" name="eventId" value={event.id} />
              <input type="hidden" name="slug" value={event.slug} />
              <button
                type="submit"
                className="rounded-[var(--radius-pill)] border px-5 py-2.5 text-sm font-semibold"
                style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}
              >
                {t.events.cancel}
              </button>
            </form>
          ) : null}
        </div>

        {/* Said plainly, on every page, because it is the one thing a reader
            could otherwise get wrong about what RORO is doing here. */}
        <p className="mt-6 text-xs" style={{ color: 'var(--text-muted)' }}>
          {t.events.postedBy}{' '}
          <Link href={`/u/${event.host.handle}`} className="hover:underline">
            {event.host.displayName}
          </Link>
          . {t.events.disclaimer}
        </p>
      </div>
    </main>
  )
}

function Fact({
  icon,
  label,
  children,
}: {
  icon: React.ReactNode
  label: string
  children: React.ReactNode
}) {
  return (
    <div
      className="rounded-[var(--radius-card)] border p-4"
      style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
    >
      <dt
        className="mb-1 flex items-center gap-1.5 font-nav text-[10px] font-semibold tracking-[0.18em] uppercase"
        style={{ color: 'var(--text-muted)' }}
      >
        {icon}
        {label}
      </dt>
      <dd className="text-sm" style={{ color: 'var(--text-primary)' }}>
        {children}
      </dd>
    </div>
  )
}

function Notice({ tone, children }: { tone: 'info' | 'warn'; children: React.ReactNode }) {
  return (
    <p
      className="mb-6 flex items-start gap-2 rounded-[var(--radius-card)] border p-3 text-sm"
      style={{
        borderColor: tone === 'warn' ? 'var(--danger)' : 'var(--border-strong)',
        backgroundColor: 'var(--surface-inset)',
        color: 'var(--text-secondary)',
      }}
    >
      <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  )
}
