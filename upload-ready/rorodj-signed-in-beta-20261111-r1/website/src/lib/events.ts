import type { EventKind } from '@/generated/prisma'
import type { Dictionary } from '@/lib/i18n/dictionaries/en'

/**
 * Presentation helpers for events, shared by the card, the detail page and the
 * home rail so the three cannot render the same night three different ways.
 *
 * Everything here is deliberately locale-fixed to de-DE. The audience is
 * German and the thing being formatted is a date and a door price in euros —
 * rendering "3/14/2026" and "$12.00" to someone deciding whether to go out in
 * Leipzig is worse than useless. It is also the one place a stray `toLocale…`
 * call would otherwise differ between server and client and cause a hydration
 * mismatch, which is how date rendering usually breaks.
 */

const LOCALE = 'de-DE'
/** Fixed rather than the reader's: a Berlin door time is a Berlin door time. */
const TZ = 'Europe/Berlin'

export const EVENT_KIND_LABELS: Record<EventKind, string> = {
  CLUB_NIGHT: 'Club night',
  CONCERT: 'Concert',
  FESTIVAL: 'Festival',
  OPEN_DECKS: 'Open decks',
  WORKSHOP: 'Workshop',
  LABEL_SHOWCASE: 'Label showcase',
  LIVESTREAM: 'Livestream',
  OTHER: 'Event',
}

export const EVENT_KIND_LABELS_DE: Record<EventKind, string> = {
  CLUB_NIGHT: 'Clubnacht',
  CONCERT: 'Konzert',
  FESTIVAL: 'Festival',
  OPEN_DECKS: 'Open Decks',
  WORKSHOP: 'Workshop',
  LABEL_SHOWCASE: 'Label-Showcase',
  LIVESTREAM: 'Livestream',
  OTHER: 'Event',
}

/** The pieces the date block on a card needs, already formatted. */
export function formatEventWhen(startsAt: Date): { day: string; month: string; time: string } {
  return {
    day: new Intl.DateTimeFormat(LOCALE, { day: '2-digit', timeZone: TZ }).format(startsAt),
    month: new Intl.DateTimeFormat(LOCALE, { month: 'short', timeZone: TZ }).format(startsAt),
    time: new Intl.DateTimeFormat(LOCALE, {
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: TZ,
    }).format(startsAt),
  }
}

/** The long form for the detail page: "Samstag, 14. März 2026, 23:00". */
export function formatEventDateLong(startsAt: Date): string {
  return new Intl.DateTimeFormat(LOCALE, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: TZ,
  }).format(startsAt)
}

/**
 * Door price.
 *
 * Null and zero are genuinely different answers and are rendered differently:
 * null is "the host did not say", zero is "it is free". Collapsing them would
 * promise free entry on every listing whose host simply left the field empty —
 * which is a claim about someone else's night that RORO is in no position to
 * make.
 */
export function formatDoorPrice(
  doorPriceMinor: number | null,
  currency: string,
  t: Dictionary,
): string {
  if (doorPriceMinor == null) return t.events.doorTbc
  if (doorPriceMinor === 0) return t.events.freeEntry
  return new Intl.NumberFormat(LOCALE, { style: 'currency', currency }).format(doorPriceMinor / 100)
}

/**
 * Kind labels for the active locale.
 *
 * The two frozen English/German maps below stay for callers that genuinely
 * have no dictionary (the admin queue, which is staff-only and English), but
 * anything a visitor reads must come through here — otherwise the badge on a
 * card says "Club night" on an otherwise fully German page.
 */
export function eventKindLabels(t: Dictionary): Record<EventKind, string> {
  return {
    CLUB_NIGHT: t.events.kindClubNight,
    CONCERT: t.events.kindConcert,
    FESTIVAL: t.events.kindFestival,
    OPEN_DECKS: t.events.kindOpenDecks,
    WORKSHOP: t.events.kindWorkshop,
    LABEL_SHOWCASE: t.events.kindLabelShowcase,
    LIVESTREAM: t.events.kindLivestream,
    OTHER: t.events.kindOther,
  }
}
