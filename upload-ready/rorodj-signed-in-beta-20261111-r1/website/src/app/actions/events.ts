'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import type { EventKind } from '@/generated/prisma'
import { requireStaff, requireUser } from '@/lib/auth'
import {
  cancelEvent,
  createEvent,
  reviewEvent,
  submitEvent,
  toggleInterest,
} from '@/server/services/event-service'

/**
 * Event actions.
 *
 * Every one of these starts with `requireUser()` rather than trusting a hidden
 * field or a prop. A server action is a public POST endpoint with a generated
 * name — it is reachable by anything that can read the page's JavaScript, so
 * the identity has to come from the session cookie on the server and from
 * nowhere else.
 */

const KINDS: EventKind[] = [
  'CLUB_NIGHT',
  'CONCERT',
  'FESTIVAL',
  'OPEN_DECKS',
  'WORKSHOP',
  'LABEL_SHOWCASE',
  'LIVESTREAM',
  'OTHER',
]

function readKind(value: FormDataEntryValue | null): EventKind {
  const raw = typeof value === 'string' ? value : ''
  return KINDS.includes(raw as EventKind) ? (raw as EventKind) : 'OTHER'
}

function readText(form: FormData, field: string): string {
  const value = form.get(field)
  return typeof value === 'string' ? value : ''
}

/**
 * A `datetime-local` input submits wall-clock time with no zone — "2026-03-14
 * T23:00". Parsing that with `new Date()` interprets it in the *server's* zone,
 * which on the droplet is UTC, so a 23:00 Berlin door time would be stored as
 * 23:00Z and shown back to everyone as 00:00. The offset is appended explicitly
 * so the instant stored is the one the host meant.
 */
function readBerlinDateTime(form: FormData, field: string): Date | null {
  const raw = readText(form, field).trim()
  if (!raw) return null

  // `datetime-local` submits "YYYY-MM-DDTHH:MM", but appends ":SS" when the
  // control has a seconds step — Firefox and some mobile pickers do. Appending
  // a fixed ":00" to a value that already carried seconds produced
  // "…T23:00:00:00Z", which parses as Invalid Date, and the whole submission
  // came back as "Pick a start date and time" with a perfectly good date in
  // the field. Normalise to minutes first so both shapes land here identically.
  const minutes = raw.slice(0, 16)

  // Berlin is UTC+1, or UTC+2 under summer time. Rather than hardcode either,
  // ask Intl what the offset is on that date and apply it.
  const naive = new Date(`${minutes}:00Z`)
  if (Number.isNaN(naive.getTime())) return null

  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Europe/Berlin',
    timeZoneName: 'longOffset',
  }).formatToParts(naive)
  const offset = parts.find((p) => p.type === 'timeZoneName')?.value ?? 'GMT+01:00'
  const sign = offset.includes('-') ? '-' : '+'
  // Renamed off `minutes` — that name now holds the normalised timestamp
  // above, and shadowing it here silently built the date from the wrong string.
  const [hours = '01', offsetMinutes = '00'] = offset.replace(/^GMT[+-]?/, '').split(':')

  const parsed = new Date(
    `${minutes}:00${sign}${hours.padStart(2, '0')}:${offsetMinutes.padStart(2, '0')}`,
  )
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

/** Euros as typed ("12", "12,50", "12.50") to integer cents, or null. */
function readDoorPrice(form: FormData): number | null {
  const raw = readText(form, 'doorPrice').trim().replace(',', '.')
  if (!raw) return null
  const value = Number(raw)
  if (!Number.isFinite(value) || value < 0) return null
  return Math.round(value * 100)
}

export interface EventFormState {
  error: string | null
}

export async function createEventAction(
  _prev: EventFormState,
  form: FormData,
): Promise<EventFormState> {
  const user = await requireUser()

  const startsAt = readBerlinDateTime(form, 'startsAt')
  if (!startsAt) return { error: 'Pick a start date and time.' }

  const lineupRaw = readText(form, 'lineup')
  const lineup = lineupRaw
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((billedAs) => ({ billedAs }))

  let slug: string
  try {
    const event = await createEvent(user, {
      title: readText(form, 'title'),
      description: readText(form, 'description'),
      kind: readKind(form.get('kind')),
      startsAt,
      endsAt: readBerlinDateTime(form, 'endsAt'),
      venueName: readText(form, 'venueName'),
      addressLine: readText(form, 'addressLine'),
      city: readText(form, 'city'),
      country: readText(form, 'country') || 'DE',
      ticketUrl: readText(form, 'ticketUrl'),
      doorPriceMinor: readDoorPrice(form),
      ageRestriction: readText(form, 'ageRestriction'),
      genres: readText(form, 'genres').split(',').map((g) => g.trim()).filter(Boolean),
      lineup,
    })

    // Straight into review rather than leaving it as a draft the host has to
    // remember to submit. The form only exists to put something on, so a draft
    // sitting in limbo after a completed form is a step that only ever loses
    // submissions.
    await submitEvent(user, event.id)
    slug = event.slug
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Could not save that event.' }
  }

  revalidatePath('/events')
  // Outside the try: redirect() signals by throwing, so catching around it
  // would turn a successful submit into "Could not save that event."
  redirect(`/events/${slug}`)
}

export async function toggleInterestAction(
  eventId: string,
): Promise<{ interested: boolean; interestCount: number }> {
  const user = await requireUser()
  const result = await toggleInterest(user, eventId)
  revalidatePath('/events')
  return result
}

/**
 * Staff decision on a pending submission.
 *
 * `requireStaff()` again here rather than trusting that the admin page
 * rendered the form: a server action is a public endpoint, and "the button was
 * only drawn for staff" is not an authorisation check.
 */
export async function reviewEventAction(form: FormData): Promise<void> {
  await requireStaff()
  const user = await requireUser()

  const eventId = readText(form, 'eventId')
  const approve = readText(form, 'decision') === 'approve'
  const note = readText(form, 'note')

  // A rejection with no reason is a dead end for the host — they see "we
  // didn't put this up" and have nothing to act on. Approval needs none.
  if (!approve && !note.trim()) {
    throw new Error('Give a reason when turning a submission down.')
  }

  await reviewEvent(user, eventId, { approve, note })

  revalidatePath('/admin/events')
  revalidatePath('/events')
  revalidatePath('/')
}

/** A host calling off their own night, or staff doing it for them. */
export async function cancelEventAction(form: FormData): Promise<void> {
  const user = await requireUser()
  const eventId = readText(form, 'eventId')
  const slug = readText(form, 'slug')

  await cancelEvent(user, eventId)

  revalidatePath('/events')
  revalidatePath('/')
  if (slug) revalidatePath(`/events/${slug}`)
}
