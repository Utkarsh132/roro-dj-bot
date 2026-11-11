import 'server-only'
import type { Event, EventKind, EventStatus, Prisma } from '@/generated/prisma'
import { isStaff, type SessionUser } from '@/lib/auth'
import { db } from '@/lib/db'
import { badRequest, forbidden, notFound } from '@/lib/errors'
import { slugify } from '@/lib/handles'

/**
 * Events — gigs, club nights, showcases.
 *
 * The rule that shapes everything here: **RORO lists the night, it does not
 * sell the ticket.** No cart, no checkout, no licence, no payout. A reader is
 * sent to whoever is actually selling. That keeps the platform out of
 * ticketing law, out of refunds and chargebacks, and out of a market it has no
 * part in — and it is why `ticketUrl` is a plain outbound link rather than
 * anything this codebase owns.
 *
 * Two sources fill the listing and they are not equally trusted:
 *
 * - **RORO's own nights** carry `official` and go straight to PUBLISHED.
 * - **Member submissions** land as PENDING and wait for staff. An open
 *   listing that published on submit would be an advertising board inside a
 *   week, and the first thing on it would be whatever spams hardest.
 *
 * `official` is never settable from a submission input for the same reason a
 * verification badge is not: it is the one field whose whole value is that a
 * member cannot set it.
 */

const SLUG_MAX = 70
const MAX_SLUG_ATTEMPTS = 30
const DEFAULT_PAGE_SIZE = 24
const MAX_PAGE_SIZE = 60
const MAX_TITLE_LENGTH = 140
const MAX_DESCRIPTION_LENGTH = 8_000
const MAX_VENUE_LENGTH = 160
const MAX_CITY_LENGTH = 80
const MAX_LINEUP = 40
const MAX_GENRES = 8
/** A night more than three years out is a typo far more often than a plan. */
const MAX_YEARS_AHEAD = 3

export interface ListEventsFilters {
  cursor?: string
  limit?: number
  city?: string
  kind?: EventKind
  /** Only RORO's own nights. Drives the "coming soon" rail on the home page. */
  officialOnly?: boolean
  /** Include dates that have already happened. Off by default: a listing whose
   *  top item is last month reads as abandoned. */
  includePast?: boolean
}

export interface EventPage {
  items: Event[]
  nextCursor: string | null
}

function pageSize(limit: number | undefined): number {
  return Math.min(Math.max(limit ?? DEFAULT_PAGE_SIZE, 1), MAX_PAGE_SIZE)
}

function trimmed(value: string, max: number, field: string): string {
  const next = value.trim()
  if (!next) throw badRequest(`${field} is required.`)
  if (next.length > max) throw badRequest(`${field} must be ${max} characters or fewer.`)
  return next
}

/**
 * A ticket link has to be somewhere a browser will actually go. Anything but
 * http(s) is rejected rather than sanitised — `javascript:` in an href that is
 * rendered on a public page is the whole attack, and a half-cleaned URL is
 * worse than a refused one because it looks handled.
 */
function normaliseTicketUrl(raw: string | null | undefined): string | null {
  if (!raw) return null
  const value = raw.trim()
  if (!value) return null

  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw badRequest('The ticket link must be a full URL, including https://.')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw badRequest('The ticket link must start with http:// or https://.')
  }
  return url.toString()
}

export async function generateUniqueEventSlug(title: string, startsAt: Date): Promise<string> {
  // The date is part of the base rather than a disambiguator of last resort:
  // club nights are overwhelmingly recurring and named the same every month,
  // so "tresor-resident" would collide on its second outing and every one
  // after. With the date in front, the natural slug is already unique and the
  // counter below is genuinely the exception.
  const stamp = startsAt.toISOString().slice(0, 10)
  const base = slugify(`${title}-${stamp}`, SLUG_MAX) || `event-${stamp}`

  for (let attempt = 0; attempt < MAX_SLUG_ATTEMPTS; attempt += 1) {
    const candidate = attempt === 0 ? base : `${base}-${attempt + 1}`
    const clash = await db.event.findUnique({ where: { slug: candidate }, select: { id: true } })
    if (!clash) return candidate
  }
  throw badRequest('Could not derive a unique link for this event. Try a different title.')
}

export interface LineupInput {
  billedAs: string
  role?: string | null
  /** A RORO member, when the host picked one. Becomes a link to their page. */
  userId?: string | null
  startsAt?: Date | null
}

export interface CreateEventInput {
  title: string
  description: string
  kind: EventKind
  startsAt: Date
  endsAt?: Date | null
  venueName: string
  addressLine?: string | null
  city: string
  country?: string
  ticketUrl?: string | null
  doorPriceMinor?: number | null
  ageRestriction?: string | null
  genres?: string[]
  lineup?: LineupInput[]
  coverAssetId?: string | null
}

function validateDates(startsAt: Date, endsAt: Date | null | undefined): void {
  if (Number.isNaN(startsAt.getTime())) throw badRequest('The start date is not a valid date.')

  const horizon = new Date()
  horizon.setFullYear(horizon.getFullYear() + MAX_YEARS_AHEAD)
  if (startsAt > horizon) {
    throw badRequest(`The start date is more than ${MAX_YEARS_AHEAD} years away.`)
  }

  if (endsAt) {
    if (Number.isNaN(endsAt.getTime())) throw badRequest('The end date is not a valid date.')
    // Strictly after, not "on or after": a night that ends at the instant it
    // begins is a data-entry slip, and rendering it produces "21:00–21:00".
    if (endsAt <= startsAt) throw badRequest('The end time must be after the start time.')
  }
}

/**
 * Create an event as a draft.
 *
 * Staff creating one may mark it `official`; everyone else may not, and the
 * flag is not read from the input at all rather than read-and-ignored, so a
 * future caller cannot accidentally start honouring it.
 */
export async function createEvent(
  actor: SessionUser,
  input: CreateEventInput,
  options: { official?: boolean } = {},
): Promise<Event> {
  const title = trimmed(input.title, MAX_TITLE_LENGTH, 'Title')
  const description = trimmed(input.description, MAX_DESCRIPTION_LENGTH, 'Description')
  const venueName = trimmed(input.venueName, MAX_VENUE_LENGTH, 'Venue')
  const city = trimmed(input.city, MAX_CITY_LENGTH, 'City')

  validateDates(input.startsAt, input.endsAt)

  if (input.doorPriceMinor != null) {
    if (!Number.isInteger(input.doorPriceMinor) || input.doorPriceMinor < 0) {
      throw badRequest('The door price must be a whole number of cents, or left empty.')
    }
  }

  const genres = (input.genres ?? []).map((g) => g.trim()).filter(Boolean).slice(0, MAX_GENRES)
  const lineup = (input.lineup ?? []).slice(0, MAX_LINEUP)
  const official = options.official === true && isStaff(actor)

  const slug = await generateUniqueEventSlug(title, input.startsAt)

  return db.event.create({
    data: {
      slug,
      hostId: actor.id,
      title,
      description,
      kind: input.kind,
      status: 'DRAFT',
      official,
      startsAt: input.startsAt,
      endsAt: input.endsAt ?? null,
      venueName,
      addressLine: input.addressLine?.trim() || null,
      city,
      country: (input.country ?? 'DE').trim().toUpperCase().slice(0, 2),
      ticketUrl: normaliseTicketUrl(input.ticketUrl),
      doorPriceMinor: input.doorPriceMinor ?? null,
      ageRestriction: input.ageRestriction?.trim() || null,
      genres,
      coverAssetId: input.coverAssetId ?? null,
      lineup: {
        create: lineup.map((slot, position) => ({
          billedAs: trimmed(slot.billedAs, MAX_VENUE_LENGTH, 'Artist name'),
          role: slot.role?.trim() || null,
          userId: slot.userId ?? null,
          startsAt: slot.startsAt ?? null,
          position,
        })),
      },
    },
  })
}

async function requireOwnEvent(actor: SessionUser, eventId: string): Promise<Event> {
  const event = await db.event.findFirst({ where: { id: eventId, deletedAt: null } })
  if (!event) throw notFound('Event not found.')
  if (event.hostId !== actor.id && !isStaff(actor)) {
    throw forbidden('This is not your event.')
  }
  return event
}

/**
 * Hand a draft to staff for review — or, for staff and for RORO's own nights,
 * publish it outright.
 *
 * The shortcut is not a convenience: making staff queue their own posts for
 * themselves produces a review step nobody performs, and a review step nobody
 * performs is worse than none because it still looks like one from outside.
 */
export async function submitEvent(actor: SessionUser, eventId: string): Promise<Event> {
  const event = await requireOwnEvent(actor, eventId)
  if (event.status !== 'DRAFT' && event.status !== 'REJECTED') {
    throw badRequest('Only a draft can be submitted.')
  }

  const goesLiveNow = isStaff(actor)
  return db.event.update({
    where: { id: event.id },
    data: {
      status: goesLiveNow ? 'PUBLISHED' : 'PENDING',
      publishedAt: goesLiveNow ? new Date() : null,
      moderationNote: null,
    },
  })
}

/** Staff decision on a pending submission. */
export async function reviewEvent(
  actor: SessionUser,
  eventId: string,
  decision: { approve: boolean; note?: string | null },
): Promise<Event> {
  if (!isStaff(actor)) throw forbidden('Only staff can review events.')

  const event = await db.event.findFirst({ where: { id: eventId, deletedAt: null } })
  if (!event) throw notFound('Event not found.')

  return db.event.update({
    where: { id: event.id },
    data: {
      status: decision.approve ? 'PUBLISHED' : 'REJECTED',
      publishedAt: decision.approve ? (event.publishedAt ?? new Date()) : event.publishedAt,
      moderationNote: decision.note?.trim() || null,
    },
  })
}

/**
 * Call off a published night.
 *
 * Cancelled rather than deleted, and deliberately still visible: people marked
 * themselves interested on the strength of it, and the only way they find out
 * it is off is if the page that told them about it says so. A row that vanishes
 * leaves them turning up.
 */
export async function cancelEvent(actor: SessionUser, eventId: string): Promise<Event> {
  const event = await requireOwnEvent(actor, eventId)
  return db.event.update({ where: { id: event.id }, data: { status: 'CANCELLED' } })
}

export interface EventListItem {
  id: string
  slug: string
  title: string
  kind: EventKind
  status: EventStatus
  official: boolean
  startsAt: Date
  endsAt: Date | null
  venueName: string
  city: string
  country: string
  ticketUrl: string | null
  doorPriceMinor: number | null
  currency: string
  genres: string[]
  interestCount: number
  coverAssetId: string | null
  host: { handle: string; displayName: string }
  lineup: { billedAs: string; role: string | null; user: { handle: string } | null }[]
}

const LIST_SELECT = {
  id: true,
  slug: true,
  title: true,
  kind: true,
  status: true,
  official: true,
  startsAt: true,
  endsAt: true,
  venueName: true,
  city: true,
  country: true,
  ticketUrl: true,
  doorPriceMinor: true,
  currency: true,
  genres: true,
  interestCount: true,
  coverAssetId: true,
  host: { select: { handle: true, displayName: true } },
  lineup: {
    orderBy: { position: 'asc' },
    select: { billedAs: true, role: true, user: { select: { handle: true } } },
  },
} satisfies Prisma.EventSelect

/**
 * The public listing: what is on, soonest first.
 *
 * Ordered by `startsAt` rather than by recency of posting. A listing sorted by
 * when someone typed it up tells a reader nothing about whether they can still
 * go, which is the only question they came with.
 */
export async function listEvents(filters: ListEventsFilters = {}): Promise<{
  items: EventListItem[]
  nextCursor: string | null
}> {
  const take = pageSize(filters.limit)

  const where: Prisma.EventWhereInput = {
    deletedAt: null,
    // CANCELLED is included on purpose — see cancelEvent. The card renders it
    // struck through rather than hiding it.
    status: { in: ['PUBLISHED', 'CANCELLED'] },
    ...(filters.includePast ? {} : { startsAt: { gte: new Date() } }),
    ...(filters.city ? { city: { equals: filters.city, mode: 'insensitive' } } : {}),
    ...(filters.kind ? { kind: filters.kind } : {}),
    ...(filters.officialOnly ? { official: true } : {}),
  }

  const rows = await db.event.findMany({
    where,
    select: LIST_SELECT,
    orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
    take: take + 1,
    ...(filters.cursor ? { cursor: { id: filters.cursor }, skip: 1 } : {}),
  })

  const items = rows.slice(0, take)
  return { items, nextCursor: rows.length > take ? (items.at(-1)?.id ?? null) : null }
}

/** Everything the detail page renders, including the host's own drafts. */
export async function getEventBySlug(
  slug: string,
  actor: SessionUser | null,
): Promise<(EventListItem & { description: string; addressLine: string | null; ageRestriction: string | null; hostId: string; moderationNote: string | null }) | null> {
  const event = await db.event.findFirst({
    where: { slug, deletedAt: null },
    select: {
      ...LIST_SELECT,
      description: true,
      addressLine: true,
      ageRestriction: true,
      hostId: true,
      moderationNote: true,
    },
  })
  if (!event) return null

  // A draft or a pending submission is visible to its host and to staff, and
  // to nobody else — otherwise the listing's review step is decorative, since
  // the URL is guessable from the title.
  const isPublic = event.status === 'PUBLISHED' || event.status === 'CANCELLED'
  const maySee = isPublic || (actor != null && (actor.id === event.hostId || isStaff(actor)))
  return maySee ? event : null
}

/**
 * Mark yourself interested, or take it back.
 *
 * The count is kept on the row and moved in the same transaction as the join,
 * so the number on a card cannot disagree with the rows behind it. Recounting
 * on read instead would mean a COUNT per card on every listing render.
 */
export async function toggleInterest(
  actor: SessionUser,
  eventId: string,
): Promise<{ interested: boolean; interestCount: number }> {
  return db.$transaction(async (tx) => {
    const event = await tx.event.findFirst({
      where: { id: eventId, deletedAt: null },
      select: { id: true },
    })
    if (!event) throw notFound('Event not found.')

    const existing = await tx.eventInterest.findUnique({
      where: { eventId_userId: { eventId, userId: actor.id } },
      select: { id: true },
    })

    if (existing) {
      await tx.eventInterest.delete({ where: { id: existing.id } })
      const updated = await tx.event.update({
        where: { id: eventId },
        data: { interestCount: { decrement: 1 } },
        select: { interestCount: true },
      })
      return { interested: false, interestCount: updated.interestCount }
    }

    await tx.eventInterest.create({ data: { eventId, userId: actor.id } })
    const updated = await tx.event.update({
      where: { id: eventId },
      data: { interestCount: { increment: 1 } },
      select: { interestCount: true },
    })
    return { interested: true, interestCount: updated.interestCount }
  })
}

export async function isInterested(userId: string, eventId: string): Promise<boolean> {
  const row = await db.eventInterest.findUnique({
    where: { eventId_userId: { eventId, userId } },
    select: { id: true },
  })
  return row != null
}

/** The host's own events, including drafts and rejections, newest date first. */
export async function listEventsForHost(actor: SessionUser): Promise<EventListItem[]> {
  return db.event.findMany({
    where: { hostId: actor.id, deletedAt: null },
    select: LIST_SELECT,
    orderBy: { startsAt: 'desc' },
    take: MAX_PAGE_SIZE,
  })
}
