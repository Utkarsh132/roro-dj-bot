'use client'

import { useActionState } from 'react'
import { useFormStatus } from 'react-dom'
import { createEventAction, type EventFormState } from '@/app/actions/events'

import type { EventKind } from '@/generated/prisma'
import type { Dictionary } from '@/lib/i18n/dictionaries/en'

/**
 * The submission form.
 *
 * Plain uncontrolled inputs inside a `<form action={…}>`: every field is read
 * from FormData on the server, so the form submits and validates without
 * JavaScript, and nothing here has to mirror server state in React.
 *
 * Validation lives in `event-service.ts`, not in this component. A second copy
 * of the rules here would be the copy that drifts, and it is the server's that
 * actually protects the table.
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

const INITIAL: EventFormState = { error: null }

export function EventForm({ t }: { t: Dictionary['events'] }) {
  const [state, formAction] = useActionState(createEventAction, INITIAL)

  // Built here rather than imported from lib/events: this is a client
  // component and the kind labels have to arrive already resolved for the
  // reader's language.
  const kinds: Record<EventKind, string> = {
    CLUB_NIGHT: t.kindClubNight,
    CONCERT: t.kindConcert,
    FESTIVAL: t.kindFestival,
    OPEN_DECKS: t.kindOpenDecks,
    WORKSHOP: t.kindWorkshop,
    LABEL_SHOWCASE: t.kindLabelShowcase,
    LIVESTREAM: t.kindLivestream,
    OTHER: t.kindOther,
  }

  return (
    <form action={formAction} className="mt-8 flex flex-col gap-5">
      {state.error ? (
        <p
          role="alert"
          className="rounded-[var(--radius-card)] border p-3 text-sm"
          style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}
        >
          {state.error}
        </p>
      ) : null}

      <Row>
        <Field label={t.fName} hint={t.fNameHint}>
          <input name="title" required maxLength={140} className={INPUT} placeholder="Kellerdeck 004" />
        </Field>
        <Field label={t.fType}>
          <select name="kind" className={INPUT} defaultValue="CLUB_NIGHT">
            {KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {kinds[kind]}
              </option>
            ))}
          </select>
        </Field>
      </Row>

      <Row>
        {/* datetime-local, read back as Europe/Berlin on the server — see
            readBerlinDateTime in actions/events.ts. */}
        <Field label={t.fStarts} hint={t.fStartsHint}>
          <input type="datetime-local" name="startsAt" required className={INPUT} />
        </Field>
        <Field label={t.fEnds} hint={t.fEndsHint}>
          <input type="datetime-local" name="endsAt" className={INPUT} />
        </Field>
      </Row>

      <Row>
        <Field label={t.fVenue}>
          <input name="venueName" required maxLength={160} className={INPUT} placeholder="Institut für Zukunft" />
        </Field>
        <Field label={t.fCity}>
          <input name="city" required maxLength={80} className={INPUT} placeholder="Leipzig" />
        </Field>
      </Row>

      <Field label={t.fAddress} hint={t.fAddressHint}>
        <input name="addressLine" maxLength={200} className={INPUT} />
      </Field>

      <Row>
        <Field label={t.fPrice} hint={t.fPriceHint}>
          <input name="doorPrice" inputMode="decimal" className={INPUT} placeholder="12" />
        </Field>
        <Field label={t.fAge} hint={t.fAgeHint}>
          <input name="ageRestriction" maxLength={40} className={INPUT} placeholder="18+" />
        </Field>
      </Row>

      <Field label={t.fTicket} hint={t.fTicketHint}>
        <input type="url" name="ticketUrl" className={INPUT} placeholder="https://..." />
      </Field>

      <Field label={t.fLineup} hint={t.fLineupHint}>
        <textarea name="lineup" rows={4} className={INPUT} placeholder={'Nala\nSchwarzlicht b2b Mira\nresident: Ojo'} />
      </Field>

      <Field label={t.fGenres} hint={t.fGenresHint}>
        <input name="genres" className={INPUT} placeholder="Techno, Breaks" />
      </Field>

      <Field label={t.fDescription} hint={t.fDescriptionHint}>
        <textarea name="description" required rows={7} maxLength={8000} className={INPUT} />
      </Field>

      <input type="hidden" name="country" value="DE" />

      <Submit labels={{ submit: t.submit, submitting: t.submitting }} />
    </form>
  )
}

const INPUT =
  'w-full rounded-[var(--radius-card)] border bg-[var(--surface-inset)] px-3 py-2 text-sm text-[var(--text-primary)] border-[var(--border-subtle)] focus:border-[var(--accent)] focus:outline-none'

function Row({ children }: { children: React.ReactNode }) {
  return <div className="grid gap-5 sm:grid-cols-2">{children}</div>
}

function Field({
  label,
  hint,
  children,
}: {
  label: string
  hint?: string
  children: React.ReactNode
}) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
        {label}
      </span>
      {children}
      {hint ? (
        <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
          {hint}
        </span>
      ) : null}
    </label>
  )
}

/**
 * Separate component because `useFormStatus` reports on the nearest enclosing
 * form — read inside `EventForm` itself it would always be false, since the
 * hook has to be below the `<form>` in the tree rather than beside it.
 */
function Submit({ labels }: { labels: { submit: string; submitting: string } }) {
  const { pending } = useFormStatus()
  return (
    <button
      type="submit"
      disabled={pending}
      className="self-start rounded-[var(--radius-pill)] px-6 py-2.5 text-sm font-semibold disabled:opacity-60"
      style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
    >
      {pending ? labels.submitting : labels.submit}
    </button>
  )
}
