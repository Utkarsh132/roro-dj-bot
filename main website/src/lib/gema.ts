import type { GemaStatus } from '@/generated/prisma'

/**
 * GEMA — Germany's collecting society.
 *
 * One module so the enrolment form, the profile, the track wizard, the beat
 * page and the admin view all say the same thing. The wording here is the
 * wording everywhere; a field asked one way and displayed another is how a
 * platform ends up with data nobody trusts.
 *
 * ## Why this is in the product at all
 *
 * GEMA administers performing and mechanical rights on behalf of its members.
 * A member has assigned those rights to GEMA and **cannot licence them away
 * privately** — so a beat by a GEMA member is not the same product as a beat by
 * a non-member, whatever the licence tier says. The buyer still needs a GEMA
 * licence for public performance and still has reporting obligations.
 *
 * That makes this a rights fact, not a profile decoration. RORO's whole claim
 * is that it keeps a clear record of what was agreed, and a marketplace in
 * Berlin that never asked would be selling licences with a hole in them.
 *
 * ## What is deliberately NOT done here
 *
 * Nothing is verified. RORO has no access to GEMA's register, so every value is
 * self-declared and is labelled as such wherever it is shown. Presenting an
 * unverified declaration as a confirmed fact would be worse than not collecting
 * it — a buyer would rely on it.
 */

export const GEMA_STATUSES = ['NONE', 'MEMBER', 'PENDING', 'UNDISCLOSED'] as const

export interface GemaStatusMeta {
  /** Short label for a chip or a table cell. */
  label: string
  /** How it is offered as a choice, in the first person. */
  choice: string
  /** What it means for someone licensing the work. */
  buyerNote: string
  /** Chips use the palette, never a hardcoded colour. */
  tone: 'accent' | 'secondary' | 'muted' | 'warning'
}

export const GEMA_STATUS_META: Record<GemaStatus, GemaStatusMeta> = {
  MEMBER: {
    label: 'GEMA member',
    choice: 'Yes — I am a GEMA member',
    buyerNote:
      'Performing and mechanical rights are administered by GEMA, not by the producer. You will still need a GEMA licence for public performance and broadcast, and usage must be reported to them.',
    tone: 'accent',
  },
  NONE: {
    label: 'Not a GEMA member',
    choice: 'No — I am not a member of GEMA or any collecting society',
    buyerNote:
      'The producer administers these rights directly, so the licence you buy here is the whole agreement.',
    tone: 'secondary',
  },
  PENDING: {
    label: 'GEMA application pending',
    choice: 'I have applied and am waiting to hear back',
    buyerNote:
      'Membership has been applied for but is not confirmed. Treat this as likely to become GEMA-administered and check before a commercial release.',
    tone: 'warning',
  },
  UNDISCLOSED: {
    label: 'Not stated',
    choice: 'Prefer not to say',
    buyerNote:
      'The producer has not said whether they are a member. Ask them before releasing commercially — it changes what you have to license and report.',
    tone: 'muted',
  },
}

/**
 * IPI/CAE name number: exactly 11 digits.
 *
 * Formatting is stripped before checking, because the number is written with
 * spaces and dots in different places by different societies and refusing a
 * correct number over punctuation would just make people give up. Nine-digit
 * legacy CAE numbers are accepted and left-padded, which is how they are
 * mapped to IPI.
 */
export function normaliseIpi(input: string | null | undefined): string | null {
  if (!input) return null
  const digits = input.replace(/\D/g, '')
  if (digits.length === 11) return digits
  if (digits.length === 9) return digits.padStart(11, '0')
  return null
}

export function isValidIpi(input: string | null | undefined): boolean {
  return normaliseIpi(input) !== null
}

/** Grouped 00000000000 → 000 00 000 000, as societies print it. */
export function formatIpi(input: string | null | undefined): string | null {
  const digits = normaliseIpi(input)
  if (!digits) return null
  return `${digits.slice(0, 3)} ${digits.slice(3, 5)} ${digits.slice(5, 8)} ${digits.slice(8)}`
}

/**
 * Does a buyer need to be told something before they license this?
 *
 * True for anything except a plain "no" — a pending application and a blank are
 * both things the buyer should see, for different reasons.
 */
export function needsBuyerNotice(status: GemaStatus, trackRegistered: boolean): boolean {
  return trackRegistered || status !== 'NONE'
}

/** The sentence shown on a track, combining the work and its producer. */
export function trackGemaNotice(status: GemaStatus, trackRegistered: boolean): string {
  if (trackRegistered) {
    return 'This work is registered with GEMA. Performing and mechanical rights are administered by GEMA — you will need a GEMA licence for public performance or broadcast, and usage must be reported.'
  }
  if (status === 'MEMBER') {
    return 'The producer is a GEMA member but has not registered this work. Confirm its status with them before a commercial release.'
  }
  return GEMA_STATUS_META[status].buyerNote
}
