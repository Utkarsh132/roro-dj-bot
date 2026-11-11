'use client'

import type { Dictionary } from '@/lib/i18n/dictionaries/en'

/**
 * What the model made of the lyric.
 *
 * Kept visually distinct from the counted analysis above it, because the two
 * have different standing: that panel reports things the text contains, this
 * one reports a reading. Where they disagree the disagreement is printed rather
 * than smoothed over.
 */

export interface LyricOrigin {
  verdict: 'original' | 'uncertain' | 'likely-existing'
  confidence: number
  note: string
  title: string | null
  artist: string | null
}

export interface Recognition {
  language: string
  summary: string
  moods: string[]
  themes: string[]
  genres: string[]
  vocalStyle: 'rapped' | 'sung' | 'mixed' | 'spoken'
  bpmRange: { min: number; max: number }
  searchKeywords: string[]
  origin: LyricOrigin
  disagreements: string[]
}

const VOCAL_LABEL: Record<Recognition['vocalStyle'], string> = {
  rapped: 'Reads as rapped',
  sung: 'Reads as sung',
  mixed: 'Reads as part sung, part rapped',
  spoken: 'Reads as spoken',
}

/**
 * Confidence as words.
 *
 * A percentage next to "this might be someone else's song" invites a reader to
 * treat a guess as a measurement. The model's number is a self-report, so it is
 * rendered at the resolution it deserves.
 */
function confidenceLabel(value: number): string {
  if (value >= 0.75) return 'fairly sure'
  if (value >= 0.4) return 'not sure'
  return 'barely a hunch'
}

export function LyricRecognitionPanel({ data, t }: { data: Recognition; t: Dictionary['lyrics'] }) {
  return (
    <section className="mb-10">
      <h2 className="heading-rule mb-4 text-sm font-semibold" style={{ color: 'var(--text-muted)' }}>
        {t.recognitionTitle}
      </h2>

      {data.summary ? (
        <p className="mb-3 text-sm" style={{ color: 'var(--text-primary)' }}>
          {data.summary}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {data.language !== 'Unknown' ? <Chip>{data.language}</Chip> : null}
        <Chip>{VOCAL_LABEL[data.vocalStyle]}</Chip>
        <Chip>
          {data.bpmRange.min}–{data.bpmRange.max} BPM
        </Chip>
        {data.genres.map((genre) => (
          <Chip key={genre}>{genre}</Chip>
        ))}
        {data.moods.map((mood) => (
          <Chip key={mood}>{mood}</Chip>
        ))}
      </div>

      {data.themes.length > 0 ? (
        <p className="mt-3 text-xs" style={{ color: 'var(--text-secondary)' }}>
          Themes: {data.themes.join(', ')}
        </p>
      ) : null}

      <OriginNotice origin={data.origin} />

      {data.disagreements.length > 0 ? (
        <div
          className="mt-3 rounded-[var(--radius-card)] border p-3"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <p className="mb-1 text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
            {t.recognitionDisagree}
          </p>
          <ul className="flex flex-col gap-1">
            {data.disagreements.map((line) => (
              <li key={line} className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                · {line}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  )
}

/**
 * The "this might already be a released song" flag.
 *
 * Hedged deliberately and at every level: the model is told not to guess from
 * style, an unparseable verdict falls back to "original", and the wording here
 * never asserts. Telling a writer their own work belongs to someone else is a
 * worse failure than missing a copy, and this is a marketplace where the next
 * click spends money.
 */
function OriginNotice({ origin }: { origin: LyricOrigin }) {
  if (origin.verdict === 'original') return null

  const named = origin.title
    ? `${origin.title}${origin.artist ? ` by ${origin.artist}` : ''}`
    : null

  return (
    <div
      className="mt-4 rounded-[var(--radius-card)] border p-3"
      style={{
        borderColor: 'var(--color-warning-500)',
        backgroundColor: 'var(--surface-raised)',
      }}
      role="note"
    >
      <p className="text-xs font-semibold" style={{ color: 'var(--color-warning-500)' }}>
        {origin.verdict === 'likely-existing'
          ? 'This may be an already-released song'
          : 'These lines feel familiar'}
      </p>
      <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>
        {named ? (
          <>
            The assistant thinks it recognises this as <strong>{named}</strong>, and is{' '}
            {confidenceLabel(origin.confidence)}.{' '}
          </>
        ) : null}
        {origin.note}
      </p>
      <p className="mt-2 text-xs" style={{ color: 'var(--text-muted)' }}>
        This is a language model&rsquo;s hunch, not a rights check — it is wrong in both directions
        regularly. If the words are yours, ignore it. If they are not, sort the rights out before you
        commission a beat over them.
      </p>
    </div>
  )
}

function Chip({ children }: { children: React.ReactNode }) {
  return (
    <span
      className="rounded-full px-3 py-1 text-xs"
      style={{ backgroundColor: 'var(--secondary-soft)', color: 'var(--secondary)' }}
    >
      {children}
    </span>
  )
}
