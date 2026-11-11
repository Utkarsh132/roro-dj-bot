'use client'

import { useEffect, useState, useSyncExternalStore } from 'react'
import Link from 'next/link'
import type { Dictionary } from '@/lib/i18n/dictionaries/en'
import { useRouter } from 'next/navigation'
import { Check, ChevronLeft, ChevronRight, ImagePlus, Loader2, X } from 'lucide-react'
import {
  GENRE_SUGGESTIONS,
  INSTRUMENT_SUGGESTIONS,
  LANGUAGE_SUGGESTIONS,
  SKILL_SUGGESTIONS,
  questionsFor,
  type EnrolmentQuestion,
} from './enrolment-questions'
import { GEMA_STATUSES, GEMA_STATUS_META, isValidIpi } from '@/lib/gema'
import { MUSIC_ROLE_GROUPS, musicRolesIn } from '@/lib/music-roles'

/**
 * Enrolment.
 *
 * Five steps on the signup page itself. Nothing is written until the last one,
 * so an abandoned wizard leaves no half-built account and no taken handle.
 *
 * Two decisions worth knowing about:
 *
 * - **Progress survives a refresh.** Everything except the images is mirrored
 *   into sessionStorage on every change. Losing four steps of typing to a stray
 *   reload is the fastest way to make someone give up. Files cannot be
 *   serialised, so those alone need re-picking.
 * - **Images upload last, after the account exists.** Asset upload requires a
 *   session, and there is no session until the account is created. So the files
 *   are held in memory through the wizard and sent once signup returns. If that
 *   upload fails the account is still fine — the photo is the only thing
 *   missing, and it says so rather than pretending the whole thing failed.
 */

/** A chosen file together with the object URL previewing it. */
type Picked = { file: File; url: string } | null

type Role = 'ARTIST' | 'PRODUCER' | 'BOTH'
type Step = 1 | 2 | 3 | 4 | 5

/** Built from the dictionary, not a module constant: a constant is evaluated
 *  once at import and cannot change with the locale. */
function stepsFor(t: Dictionary['auth']): { step: Step; label: string }[] {
  return [
    { step: 1, label: t.stepAccount },
    { step: 2, label: t.stepYou },
    { step: 3, label: t.stepMusic },
    { step: 4, label: t.stepDetails },
    { step: 5, label: t.stepReview },
  ]
}

const STORAGE_KEY = 'roro.enrolment.draft'

/** sessionStorage is an external store, so it is subscribed to rather than
 *  mirrored into React state from an effect. */
const draftStore = {
  listeners: new Set<() => void>(),
  subscribe(onChange: () => void) {
    draftStore.listeners.add(onChange)
    return () => draftStore.listeners.delete(onChange)
  },
  notify() {
    for (const listener of draftStore.listeners) listener()
  },
  getSnapshot: (): string | null => {
    try {
      return window.sessionStorage.getItem(STORAGE_KEY)
    } catch {
      return null
    }
  },
  getServerSnapshot: (): string | null => null,
}

interface Draft {
  displayName: string
  handle: string
  email: string
  role: Role
  tagline: string
  bio: string
  city: string
  country: string
  languages: string[]
  genres: string[]
  instruments: string[]
  skills: string[]
  availability: 'AVAILABLE' | 'LIMITED' | 'UNAVAILABLE'
  musicRoles: string[]
  gemaStatus: 'NONE' | 'MEMBER' | 'PENDING' | 'UNDISCLOSED'
  gemaIpiNumber: string
  answers: Record<string, string>
}

const EMPTY: Draft = {
  displayName: '',
  handle: '',
  email: '',
  role: 'ARTIST',
  tagline: '',
  bio: '',
  city: '',
  country: '',
  languages: [],
  genres: [],
  instruments: [],
  skills: [],
  availability: 'AVAILABLE',
  musicRoles: [],
  gemaStatus: 'UNDISCLOSED',
  gemaIpiNumber: '',
  answers: {},
}

export interface EnrolmentWizardProps {
  /**
   * The `auth` slice of the dictionary.
   *
   * Passed in rather than read here: this is a client component and
   * getDictionary is server-only. That mismatch is why the German strings for
   * this form existed in both dictionaries for a long time without a single
   * one of them ever reaching the screen.
   */
  t: Dictionary['auth']
}

export function EnrolmentWizard({ t }: EnrolmentWizardProps) {
  const STEPS = stepsFor(t)
  const router = useRouter()
  const [step, setStep] = useState<Step>(1)
  const [draft, setDraft] = useState<Draft>(EMPTY)
  // Password is deliberately NOT part of the draft: sessionStorage survives in
  // the tab and nothing is gained by persisting a credential there.
  const [password, setPassword] = useState('')
  // Kept out of `Draft` on purpose. Draft is persisted to sessionStorage and
  // restored later; consent that survives a page reload would come back
  // already ticked, which is exactly the pre-ticked box Art. 4 Nr. 11 DSGVO
  // does not accept as consent.
  const [acceptedTerms, setAcceptedTerms] = useState(false)
  // File and its preview URL are held together and the URL is created in the
  // pick handler, not in an effect. Creating it during render would be a side
  // effect, and mirroring it into state from an effect is a cascading render.
  const [avatar, setAvatar] = useState<Picked>(null)
  const [cover, setCover] = useState<Picked>(null)
  const [submitting, setSubmitting] = useState(false)
  const [progress, setProgress] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({})

  // Whether a saved draft exists is external state, so it is read as such
  // rather than copied into state from an effect — which would also mean
  // rendering an empty form and then swapping the values underneath someone.
  const savedDraft = useSyncExternalStore(
    draftStore.subscribe,
    draftStore.getSnapshot,
    draftStore.getServerSnapshot,
  )
  const [dismissedRestore, setDismissedRestore] = useState(false)
  const [touched, setTouched] = useState(false)

  useEffect(() => {
    // Only persist once something has actually been typed, so merely opening
    // the page does not leave a draft banner waiting on the next visit.
    if (!touched) return
    try {
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(draft))
    } catch {
      // Private mode refuses storage. The wizard still works for this visit.
    }
  }, [draft, touched])

  function set<K extends keyof Draft>(key: K, value: Draft[K]) {
    setTouched(true)
    setDraft((previous) => ({ ...previous, [key]: value }))
  }

  function restoreDraft() {
    if (!savedDraft) return
    try {
      setDraft({ ...EMPTY, ...(JSON.parse(savedDraft) as Partial<Draft>) })
      setTouched(true)
    } catch {
      // A corrupt draft is not worth failing over.
    }
    setDismissedRestore(true)
  }

  function discardDraft() {
    try {
      window.sessionStorage.removeItem(STORAGE_KEY)
    } catch {
      // Nothing to remove if storage was never available.
    }
    draftStore.notify()
    setDismissedRestore(true)
  }

  const questions = questionsFor(draft.role)

  const step1Ready =
    draft.displayName.trim().length >= 2 &&
    /^[a-zA-Z0-9_](?:[a-zA-Z0-9_.-]{1,28})[a-zA-Z0-9_]$/.test(draft.handle.trim()) &&
    /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(draft.email.trim()) &&
    password.length >= 10 &&
    acceptedTerms

  async function submit() {
    setSubmitting(true)
    setError(null)
    setFieldErrors({})
    const note = (line: string) => setProgress((previous) => [...previous, line])

    try {
      note('Creating your account…')
      const response = await fetch('/api/auth/signup', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-roro-csrf': readCsrfCookie() },
        body: JSON.stringify({
          email: draft.email.trim(),
          password,
          handle: draft.handle.trim(),
          displayName: draft.displayName.trim(),
          role: draft.role,
          acceptedTerms,
          profile: {
            ...(draft.tagline.trim() ? { tagline: draft.tagline.trim() } : {}),
            ...(draft.bio.trim() ? { bio: draft.bio.trim() } : {}),
            ...(draft.city.trim() ? { city: draft.city.trim() } : {}),
            ...(draft.country.trim() ? { country: draft.country.trim().toUpperCase() } : {}),
            ...(draft.languages.length ? { languages: draft.languages } : {}),
            ...(draft.genres.length ? { genres: draft.genres } : {}),
            ...(draft.instruments.length ? { instruments: draft.instruments } : {}),
            ...(draft.skills.length ? { skills: draft.skills } : {}),
            ...(draft.musicRoles.length ? { musicRoles: draft.musicRoles } : {}),
            gemaStatus: draft.gemaStatus,
            ...(draft.gemaIpiNumber.trim() ? { gemaIpiNumber: draft.gemaIpiNumber.trim() } : {}),
            availability: draft.availability,
            answers: Object.entries(draft.answers)
              .filter(([, value]) => value.trim().length > 0)
              .map(([key, value]) => ({ key, value: value.trim() })),
          },
        }),
      })

      const body = (await response.json().catch(() => ({}))) as {
        error?: { message?: string; fieldErrors?: Record<string, string[]> }
      }

      if (!response.ok) {
        setFieldErrors(body.error?.fieldErrors ?? {})
        // Send them back to the step that owns the problem rather than leaving
        // them on Review wondering which field the server means.
        if (body.error?.fieldErrors && Object.keys(body.error.fieldErrors).some((key) =>
          ['email', 'password', 'handle', 'displayName'].includes(key),
        )) {
          setStep(1)
        }
        throw new Error(body.error?.message ?? 'That did not work. Please check the form.')
      }

      note('Account created.')

      // Images go last: uploading needs the session that only now exists.
      for (const [picked, slot] of [
        [avatar, 'avatar'],
        [cover, 'cover'],
      ] as const) {
        if (!picked) continue
        const file = picked.file
        note(`Uploading your ${slot === 'avatar' ? 'photo' : 'cover'}…`)
        try {
          await uploadProfileImage(file, slot)
        } catch {
          // The account is real and usable; only the image is missing, and
          // saying so beats implying the whole signup failed.
          note(`Your ${slot} could not be uploaded — you can add it in settings.`)
        }
      }

      try {
        window.sessionStorage.removeItem(STORAGE_KEY)
      } catch {
        // Nothing to clean up if storage was never available.
      }

      note('Done.')
      router.push(`/u/${draft.handle.trim()}`)
      router.refresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Something went wrong.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div>
      {savedDraft && !dismissedRestore && !touched ? (
        <div
          className="mb-5 flex flex-col gap-2 rounded-[var(--radius-card)] border p-3 sm:flex-row sm:items-center sm:justify-between"
          style={{ borderColor: 'var(--accent)', backgroundColor: 'var(--accent-soft)' }}
        >
          <p className="text-sm" style={{ color: 'var(--text-primary)' }}>
            You started this earlier. Pick up where you left off?
          </p>
          <div className="flex shrink-0 gap-2">
            <button
              type="button"
              onClick={restoreDraft}
              className="rounded-[var(--radius-control)] px-3 py-1.5 text-sm font-semibold"
              style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
            >
              Restore
            </button>
            <button
              type="button"
              onClick={discardDraft}
              className="rounded-[var(--radius-control)] border px-3 py-1.5 text-sm"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
            >
              Start fresh
            </button>
          </div>
        </div>
      ) : null}

      <ol className="mb-6 flex flex-wrap items-center gap-1.5">
        {STEPS.map(({ step: value, label }) => {
          const done = value < step
          const active = value === step
          return (
            <li key={value}>
              <button
                type="button"
                // Only backwards: jumping ahead would skip the gate that keeps
                // step 1 valid before an account can be created from it.
                onClick={() => value < step && setStep(value)}
                disabled={value > step}
                className="flex items-center gap-1.5 rounded-[var(--radius-pill)] border px-2.5 py-1 text-xs font-medium transition-colors disabled:cursor-default"
                style={{
                  borderColor: active ? 'var(--accent)' : 'var(--border-subtle)',
                  backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
                  color: active || done ? 'var(--text-primary)' : 'var(--text-muted)',
                }}
              >
                {done ? <Check className="size-3" style={{ color: 'var(--secondary)' }} /> : <span>{value}</span>}
                {label}
              </button>
            </li>
          )
        })}
      </ol>

      {step === 1 ? (
        <Section title="Your account" hint={t.accountHint}>
          <Text label={t.displayName} value={draft.displayName} onChange={(v) => set('displayName', v)} autoComplete="name" errors={fieldErrors.displayName} />
          <Text
            label={t.handle}
            value={draft.handle}
            onChange={(v) => set('handle', v.replace(/[^a-zA-Z0-9_.-]/g, '').toLowerCase())}
            hint={t.handleHint}
            autoComplete="username"
            errors={fieldErrors.handle}
          />
          <Text label={t.email} type="email" value={draft.email} onChange={(v) => set('email', v)} autoComplete="email" errors={fieldErrors.email} />
          <Text
            label={t.password}
            type="password"
            value={password}
            onChange={setPassword}
            hint={t.passwordHint}
            autoComplete="new-password"
            errors={fieldErrors.password}
          />
          <label className="flex cursor-pointer items-start gap-3 text-sm">
            <input
              type="checkbox"
              checked={acceptedTerms}
              onChange={(event) => setAcceptedTerms(event.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0"
              aria-describedby="terms-consent-hint"
            />
            <span style={{ color: 'var(--text-secondary)' }}>
              Ich akzeptiere die{' '}
              <Link href="/agb" target="_blank" className="underline" style={{ color: 'var(--text-primary)' }}>
                AGB
              </Link>{' '}
              und habe die{' '}
              <Link href="/datenschutz" target="_blank" className="underline" style={{ color: 'var(--text-primary)' }}>
                Datenschutzerklärung
              </Link>{' '}
              gelesen.
            </span>
          </label>
          <p id="terms-consent-hint" className="-mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>
            Wir speichern, welche Fassung du akzeptiert hast — nicht nur, dass du zugestimmt hast.
          </p>
          <Choice
            label={t.roleLabel}
            value={draft.role}
            onChange={(v) => set('role', v as Role)}
            options={[
              { value: 'ARTIST', label: 'Find beats and hire producers' },
              { value: 'PRODUCER', label: 'Sell beats and offer services' },
              { value: 'BOTH', label: 'Both' },
            ]}
          />
        </Section>
      ) : null}

      {step === 2 ? (
        <Section title="Who you are" hint={t.youHint}>
          <div className="grid gap-3 sm:grid-cols-2">
            <ImagePicker label={t.photo} picked={avatar} onPick={setAvatar} aspect="square" />
            <ImagePicker label={t.cover} picked={cover} onPick={setCover} aspect="wide" />
          </div>
          <Text label={t.tagline} value={draft.tagline} onChange={(v) => set('tagline', v)} hint={t.taglineHint} />
          <Area label="Bio" value={draft.bio} onChange={(v) => set('bio', v)} rows={4} />
          <div className="grid gap-3 sm:grid-cols-2">
            <Text label={t.city} value={draft.city} onChange={(v) => set('city', v)} />
            <Text label={t.country} value={draft.country} onChange={(v) => set('country', v.toUpperCase().slice(0, 2))} hint={t.countryHint} />
          </div>
          <Chips label={t.languages} selected={draft.languages} suggestions={LANGUAGE_SUGGESTIONS} onChange={(v) => set('languages', v)} />
        </Section>
      ) : null}

      {step === 3 ? (
        <Section title="Your music" hint="Used to match you with the right people.">
          {/* Roles first: this is the field that makes someone findable. "I need
              a mastering engineer" only works if mastering engineers have said
              that is what they are. */}
          <RolePicker
            selected={draft.musicRoles}
            onChange={(value) => set('musicRoles', value)}
          />
          <Chips label={t.genres} selected={draft.genres} suggestions={GENRE_SUGGESTIONS} onChange={(v) => set('genres', v)} />
          <Chips label={t.instruments} selected={draft.instruments} suggestions={INSTRUMENT_SUGGESTIONS} onChange={(v) => set('instruments', v)} />
          <Chips label="Skills" selected={draft.skills} suggestions={SKILL_SUGGESTIONS} onChange={(v) => set('skills', v)} />
          <Choice
            label="Availability"
            value={draft.availability}
            onChange={(v) => set('availability', v as Draft['availability'])}
            options={[
              { value: 'AVAILABLE', label: 'Available for work' },
              { value: 'LIMITED', label: 'Limited availability' },
              { value: 'UNAVAILABLE', label: 'Not taking work right now' },
            ]}
          />
        </Section>
      ) : null}

      {step === 4 ? (
        <>
          <GemaBlock
            status={draft.gemaStatus}
            ipi={draft.gemaIpiNumber}
            onStatus={(value) => set('gemaStatus', value)}
            onIpi={(value) => set('gemaIpiNumber', value)}
          />
        </>
      ) : null}

      {step === 4 ? (
        <Section
          title={draft.role === 'PRODUCER' ? 'About your work' : draft.role === 'BOTH' ? 'About your work and your projects' : 'About your projects'}
          hint="These answers are visible to RORO staff and help us match you."
        >
          {questions.map((question) => (
            <Question
              key={question.key}
              question={question}
              value={draft.answers[question.key] ?? ''}
              onChange={(value) => set('answers', { ...draft.answers, [question.key]: value })}
            />
          ))}
        </Section>
      ) : null}

      {step === 5 ? (
        <Section title="Check it over" hint="Nothing has been saved yet.">
          <Review draft={draft} avatar={avatar} cover={cover} questions={questions} />
        </Section>
      ) : null}

      {error ? (
        <p role="alert" className="mt-4 text-sm" style={{ color: 'var(--color-danger-500)' }}>
          {error}
        </p>
      ) : null}

      {progress.length > 0 ? (
        <ul className="mt-4 space-y-1 text-sm" style={{ color: 'var(--text-secondary)' }}>
          {progress.map((line, index) => (
            <li key={`${line}-${index}`}>{line}</li>
          ))}
        </ul>
      ) : null}

      <div className="mt-6 flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => setStep((previous) => Math.max(1, previous - 1) as Step)}
          disabled={step === 1 || submitting}
          className="inline-flex items-center gap-1 rounded-[var(--radius-control)] border px-3 py-2 text-sm disabled:opacity-40"
          style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
        >
          <ChevronLeft className="size-4" />
          Back
        </button>

        {step < 5 ? (
          <button
            type="button"
            onClick={() => setStep((previous) => Math.min(5, previous + 1) as Step)}
            disabled={step === 1 && !step1Ready}
            className="inline-flex items-center gap-1 rounded-[var(--radius-control)] px-4 py-2 text-sm font-semibold disabled:opacity-40"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
          >
            {step === 1 ? 'Continue' : 'Next'}
            <ChevronRight className="size-4" />
          </button>
        ) : (
          <button
            type="button"
            onClick={submit}
            disabled={submitting || !step1Ready}
            className="inline-flex items-center gap-2 rounded-[var(--radius-control)] px-4 py-2 text-sm font-semibold disabled:opacity-60"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
          >
            {submitting ? <Loader2 className="size-4 animate-spin" /> : null}
            {submitting ? 'Creating your account…' : 'Create my account'}
          </button>
        )}
      </div>

      {step === 1 && !step1Ready ? (
        <p className="mt-2 text-right text-xs" style={{ color: 'var(--text-muted)' }}>
          Fill in name, handle, email, a 10-character password, and accept the terms to continue.
        </p>
      ) : null}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Upload
// ---------------------------------------------------------------------------

/**
 * Two hops, matching the existing settings flow: upload the bytes, then attach
 * the resulting asset to a profile slot. The attach step re-checks ownership
 * server-side, so a guessed asset id cannot be pinned to someone else's profile.
 */
async function uploadProfileImage(file: File, slot: 'avatar' | 'cover'): Promise<void> {
  const form = new FormData()
  form.append('file', file)
  form.append('purpose', slot === 'avatar' ? 'AVATAR' : 'COVER_IMAGE')
  form.append('visibility', 'PUBLIC')

  const uploaded = await fetch('/api/assets/upload', {
    method: 'POST',
    headers: { 'x-roro-csrf': readCsrfCookie() },
    body: form,
  })
  if (!uploaded.ok) throw new Error('upload failed')
  const { asset } = (await uploaded.json()) as { asset: { id: string } }

  const attached = await fetch('/api/profile/images', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-roro-csrf': readCsrfCookie() },
    body: JSON.stringify({ slot, assetId: asset.id }),
  })
  if (!attached.ok) throw new Error('attach failed')
}

function readCsrfCookie(): string {
  const match = document.cookie.match(/(?:^|;\s*)roro_csrf=([^;]*)/)
  return match ? decodeURIComponent(match[1]) : ''
}

// ---------------------------------------------------------------------------
// Fields
// ---------------------------------------------------------------------------

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <div>
      <h2 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
        {title}
      </h2>
      {hint ? (
        <p className="mt-0.5 mb-4 text-sm" style={{ color: 'var(--text-secondary)' }}>
          {hint}
        </p>
      ) : null}
      <div className="flex flex-col gap-3">{children}</div>
    </div>
  )
}

const inputStyle = {
  borderColor: 'var(--border-subtle)',
  backgroundColor: 'var(--surface-base)',
  color: 'var(--text-primary)',
} as const

function Text({
  label, value, onChange, type = 'text', hint, autoComplete, errors,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  type?: string
  hint?: string
  autoComplete?: string
  errors?: string[]
}) {
  const id = `enrol-${label.toLowerCase().replace(/\s+/g, '-')}`
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
        {label}
      </label>
      <input
        id={id}
        type={type}
        value={value}
        autoComplete={autoComplete}
        onChange={(event) => onChange(event.target.value)}
        className="rounded-[var(--radius-control)] border px-3 py-2.5 text-sm outline-none focus:border-[var(--accent)]"
        style={inputStyle}
      />
      {hint ? <p className="text-xs" style={{ color: 'var(--text-muted)' }}>{hint}</p> : null}
      {errors?.map((message) => (
        <p key={message} className="text-xs" style={{ color: 'var(--color-danger-500)' }}>{message}</p>
      ))}
    </div>
  )
}

function Area({ label, value, onChange, rows = 3, hint }: { label: string; value: string; onChange: (v: string) => void; rows?: number; hint?: string }) {
  const id = `enrol-${label.toLowerCase().replace(/\s+/g, '-')}`
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>{label}</label>
      <textarea
        id={id}
        rows={rows}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="rounded-[var(--radius-control)] border px-3 py-2.5 text-sm outline-none focus:border-[var(--accent)]"
        style={inputStyle}
      />
      {hint ? <p className="text-xs" style={{ color: 'var(--text-muted)' }}>{hint}</p> : null}
    </div>
  )
}

function Choice({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: { value: string; label: string }[] }) {
  const id = `enrol-${label.toLowerCase().replace(/\s+/g, '-')}`
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>{label}</label>
      <select
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="rounded-[var(--radius-control)] border px-3 py-2.5 text-sm outline-none"
        style={inputStyle}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
    </div>
  )
}

/**
 * Suggestion chips plus a free-text escape hatch.
 *
 * The suggestions exist so the common answers are spelled consistently — a
 * catalogue where half the tracks say "Hip Hop" and half say "Hip-Hop" cannot
 * be filtered — but the field must never refuse a genre nobody thought of.
 */
function Chips({ label, selected, suggestions, onChange }: { label: string; selected: string[]; suggestions: string[]; onChange: (v: string[]) => void }) {
  const [custom, setCustom] = useState('')

  function toggle(value: string) {
    onChange(selected.includes(value) ? selected.filter((item) => item !== value) : [...selected, value])
  }

  function addCustom() {
    const value = custom.trim()
    if (!value || selected.includes(value)) return setCustom('')
    onChange([...selected, value])
    setCustom('')
  }

  return (
    <div className="flex flex-col gap-2">
      <span className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>{label}</span>

      {selected.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5">
          {selected.map((item) => (
            <li key={item}>
              <button
                type="button"
                onClick={() => toggle(item)}
                className="inline-flex items-center gap-1 rounded-[var(--radius-pill)] px-2.5 py-1 text-xs font-medium"
                style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
              >
                {item}
                <X className="size-3" />
                <span className="visually-hidden">Remove {item}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      <ul className="flex flex-wrap gap-1.5">
        {suggestions.filter((item) => !selected.includes(item)).map((item) => (
          <li key={item}>
            <button
              type="button"
              onClick={() => toggle(item)}
              className="rounded-[var(--radius-pill)] border px-2.5 py-1 text-xs transition-colors hover:border-[var(--accent)]"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
            >
              {item}
            </button>
          </li>
        ))}
      </ul>

      <div className="flex gap-2">
        <input
          value={custom}
          onChange={(event) => setCustom(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              addCustom()
            }
          }}
          placeholder="Something else…"
          className="flex-1 rounded-[var(--radius-control)] border px-3 py-1.5 text-sm outline-none focus:border-[var(--accent)]"
          style={inputStyle}
        />
        <button
          type="button"
          onClick={addCustom}
          className="rounded-[var(--radius-control)] border px-3 text-sm"
          style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
        >
          Add
        </button>
      </div>
    </div>
  )
}

function ImagePicker({
  label,
  picked,
  onPick,
  aspect,
}: {
  label: string
  picked: Picked
  onPick: (picked: Picked) => void
  aspect: 'square' | 'wide'
}) {
  function choose(file: File | null) {
    // Revoke the outgoing URL here rather than in a cleanup effect; without it
    // every re-pick leaks a blob for the lifetime of the document.
    if (picked) URL.revokeObjectURL(picked.url)
    onPick(file ? { file, url: URL.createObjectURL(file) } : null)
  }


  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>{label}</span>
      <label
        className={`relative flex cursor-pointer items-center justify-center overflow-hidden rounded-[var(--radius-card)] border border-dashed ${aspect === 'square' ? 'aspect-square' : 'aspect-[3/1]'}`}
        style={{ borderColor: 'var(--border-strong)', backgroundColor: 'var(--surface-inset)' }}
      >
        <input
          type="file"
          accept="image/jpeg,image/png,image/webp,image/avif"
          className="sr-only"
          onChange={(event) => choose(event.target.files?.[0] ?? null)}
        />
        {picked ? (
          // eslint-disable-next-line @next/next/no-img-element -- a local blob preview, never a remote asset
          <img src={picked.url} alt="" className="size-full object-cover" />
        ) : (
          <span className="flex flex-col items-center gap-1 text-xs" style={{ color: 'var(--text-muted)' }}>
            <ImagePlus className="size-5" />
            Choose a file
          </span>
        )}
      </label>
      {picked ? (
        <button type="button" onClick={() => choose(null)} className="self-start text-xs underline" style={{ color: 'var(--text-muted)' }}>
          Remove
        </button>
      ) : null}
    </div>
  )
}

function Question({ question, value, onChange }: { question: EnrolmentQuestion; value: string; onChange: (v: string) => void }) {
  if (question.kind === 'select') {
    return (
      <div className="flex flex-col gap-1.5">
        <label htmlFor={question.key} className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
          {question.label}
        </label>
        <select
          id={question.key}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className="rounded-[var(--radius-control)] border px-3 py-2.5 text-sm outline-none"
          style={inputStyle}
        >
          <option value="">Prefer not to say</option>
          {question.options?.map((option) => (
            <option key={option} value={option}>{option}</option>
          ))}
        </select>
        {question.hint ? <p className="text-xs" style={{ color: 'var(--text-muted)' }}>{question.hint}</p> : null}
      </div>
    )
  }

  if (question.kind === 'textarea') {
    return <Area label={question.label} value={value} onChange={onChange} rows={3} hint={question.hint} />
  }
  return <Text label={question.label} value={value} onChange={onChange} hint={question.hint} />
}

function Review({ draft, avatar, cover, questions }: { draft: Draft; avatar: Picked; cover: Picked; questions: EnrolmentQuestion[] }) {
  const rows: [string, string][] = [
    ['Name', draft.displayName],
    ['Handle', `@${draft.handle}`],
    ['Email', draft.email],
    ['Here to', draft.role === 'ARTIST' ? 'Find beats and hire' : draft.role === 'PRODUCER' ? 'Sell beats and services' : 'Both'],
    ['Photo', avatar ? avatar.file.name : 'Not added'],
    ['Cover', cover ? cover.file.name : 'Not added'],
    ['Tagline', draft.tagline || '—'],
    ['Location', [draft.city, draft.country].filter(Boolean).join(', ') || '—'],
    ['Languages', draft.languages.join(', ') || '—'],
    ['Genres', draft.genres.join(', ') || '—'],
    ['Instruments', draft.instruments.join(', ') || '—'],
    ['Skills', draft.skills.join(', ') || '—'],
    ...questions
      .filter((question) => (draft.answers[question.key] ?? '').trim().length > 0)
      .map((question): [string, string] => [question.label, draft.answers[question.key]]),
  ]

  return (
    <dl className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
      {rows.map(([label, value]) => (
        <div key={label} className="flex gap-4 py-2 text-sm">
          <dt className="w-32 shrink-0" style={{ color: 'var(--text-muted)' }}>{label}</dt>
          <dd className="min-w-0 flex-1 break-words" style={{ color: 'var(--text-primary)' }}>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

/**
 * Pick what you actually do.
 *
 * Grouped as the industry groups them, with the blurb under each label —
 * "vocal producer" and "music producer" are not obviously different to someone
 * new, and a list of bare job titles makes people guess. Guessed answers are
 * worse than blank ones here, because this field is what search matches on.
 */
function RolePicker({
  selected,
  onChange,
}: {
  selected: string[]
  onChange: (value: string[]) => void
}) {
  function toggle(key: string) {
    onChange(selected.includes(key) ? selected.filter((k) => k !== key) : [...selected, key])
  }

  return (
    <div className="flex flex-col gap-4">
      <div>
        <span className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
          What do you do?
        </span>
        <p className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
          Pick everything that applies. This is what people search by.
        </p>
      </div>

      {MUSIC_ROLE_GROUPS.map((group) => (
        <fieldset key={group.key} className="flex flex-col gap-2">
          <legend
            className="font-mono text-[10px] tracking-[0.2em] uppercase"
            style={{ color: 'var(--accent)' }}
          >
            {group.label}
          </legend>
          <div className="grid gap-1.5 sm:grid-cols-2">
            {musicRolesIn(group.key).map((role) => {
              const on = selected.includes(role.key)
              return (
                <button
                  key={role.key}
                  type="button"
                  onClick={() => toggle(role.key)}
                  aria-pressed={on}
                  className="rounded-[var(--radius-control)] border p-2.5 text-left transition-colors"
                  style={{
                    borderColor: on ? 'var(--accent)' : 'var(--border-subtle)',
                    backgroundColor: on ? 'var(--accent-soft)' : 'transparent',
                  }}
                >
                  <span
                    className="block text-sm font-medium"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    {role.label}
                  </span>
                  <span className="mt-0.5 block text-xs" style={{ color: 'var(--text-muted)' }}>
                    {role.blurb}
                  </span>
                </button>
              )
            })}
          </div>
        </fieldset>
      ))}
    </div>
  )
}

/**
 * Collecting-society membership.
 *
 * Asked because it changes what a buyer can actually do: a GEMA member has
 * assigned performing and mechanical rights to GEMA and cannot licence them
 * away here. It is answerable with "prefer not to say" — an unwilling answer is
 * worse than no answer, and the UNDISCLOSED value is shown to buyers as exactly
 * that rather than being quietly treated as "no".
 */
function GemaBlock({
  status,
  ipi,
  onStatus,
  onIpi,
}: {
  status: Draft['gemaStatus']
  ipi: string
  onStatus: (value: Draft['gemaStatus']) => void
  onIpi: (value: string) => void
}) {
  const ipiOk = ipi.trim().length === 0 || isValidIpi(ipi)

  return (
    <div className="mb-6 flex flex-col gap-3">
      <div>
        <span className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
          Are you a GEMA member?
        </span>
        <p className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
          GEMA administers performing and mechanical rights for its members. If you are one, those
          rights are not yours to licence directly — buyers need to know, because it changes what
          they have to license and report. Nothing here is verified; it is shown as your own
          statement.
        </p>
      </div>

      <div className="flex flex-col gap-1.5">
        {GEMA_STATUSES.map((value) => (
          <button
            key={value}
            type="button"
            onClick={() => onStatus(value)}
            aria-pressed={status === value}
            className="rounded-[var(--radius-control)] border px-3 py-2 text-left text-sm transition-colors"
            style={{
              borderColor: status === value ? 'var(--accent)' : 'var(--border-subtle)',
              backgroundColor: status === value ? 'var(--accent-soft)' : 'transparent',
              color: 'var(--text-primary)',
            }}
          >
            {GEMA_STATUS_META[value].choice}
          </button>
        ))}
      </div>

      {/* Only asked of members: a non-member has no IPI, and asking anyway
          implies they should. */}
      {status === 'MEMBER' || status === 'PENDING' ? (
        <div className="flex flex-col gap-1.5">
          <label
            htmlFor="gema-ipi"
            className="text-sm font-medium"
            style={{ color: 'var(--text-primary)' }}
          >
            IPI / CAE number (optional)
          </label>
          <input
            id="gema-ipi"
            value={ipi}
            onChange={(event) => onIpi(event.target.value)}
            placeholder="000 00 000 000"
            inputMode="numeric"
            className="rounded-[var(--radius-control)] border px-3 py-2.5 text-sm outline-none"
            style={{
              borderColor: ipiOk ? 'var(--border-subtle)' : 'var(--color-danger-500)',
              backgroundColor: 'var(--surface-base)',
              color: 'var(--text-primary)',
            }}
          />
          <p
            className="text-xs"
            style={{ color: ipiOk ? 'var(--text-muted)' : 'var(--color-danger-500)' }}
          >
            {ipiOk
              ? 'Eleven digits. Spaces and dots are fine — they are stripped.'
              : 'That is not an 11-digit IPI number. Leave it blank if you are not sure.'}
          </p>
        </div>
      ) : null}
    </div>
  )
}
