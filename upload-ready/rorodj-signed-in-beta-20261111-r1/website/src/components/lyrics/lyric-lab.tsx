'use client'

import { useState } from 'react'
import type { Dictionary } from '@/lib/i18n/dictionaries/en'
import Link from 'next/link'
import { usePlayer } from '@/components/player/player-store'
import { formatMoneyCompact, type Currency } from '@/lib/money'
import { countLineSyllables } from '@/lib/lyrics'
import { errorMessage, sendJson } from '@/components/cart/cart-client'
import { LyricChat } from './lyric-chat'
import { LyricRecognitionPanel, type Recognition } from './lyric-recognition'
import { YoutubeBeats } from './youtube-beats'

/**
 * Paste lyrics, get beats and producers that actually fit them.
 *
 * The one thing this deliberately does not do is generate music. Every result
 * is an existing beat by a real producer, with the reason it was picked stated
 * next to it, and the "how it sits" panel lines the writer's own words up
 * against a real preview rather than synthesising a vocal.
 *
 * Three surfaces here talk to third parties, and all three are opt-in per use
 * rather than automatic: the model reads the lyric only when the writer asks it
 * to, and YouTube is searched only when the writer asks for that. Sending
 * unreleased words to OpenAI on page load, in the background, for someone who
 * only wanted the catalogue match, would be a decision made on their behalf.
 * Each is also switched off entirely unless the deployment has the key, which
 * is why the props exist.
 */

interface MoodScore {
  mood: string
  score: number
  matched: string[]
}

interface Analysis {
  lineCount: number
  wordCount: number
  syllableCount: number
  density: number
  repetitionRatio: number
  sections: { label: string; lines: string[]; density: number }[]
  moods: MoodScore[]
  themes: string[]
  bpmRange: { min: number; max: number }
  suggestedGenres: string[]
  notes: string[]
}

interface BeatMatch {
  trackId: string
  slug: string
  title: string
  producerHandle: string
  producerName: string
  bpm: number | null
  musicalKey: string | null
  genre: string | null
  mood: string | null
  artworkUrl: string | null
  previewUrl: string | null
  fromPriceMinor: number | null
  currency: string | null
  score: number
  reasons: string[]
}

interface ProducerMatch {
  handle: string
  displayName: string
  city: string | null
  avatarUrl: string | null
  followerCount: number
  trackCount: number
  reasons: string[]
  matchingTrackTitles: string[]
  score: number
}

interface MatchResponse {
  analysis: Analysis
  beats: BeatMatch[]
  producers: ProducerMatch[]
  limitations: string[]
}

const EXAMPLE = `Cold light through the blinds again
I keep the radio low
You said you'd call me when it landed
That was a month ago

Hold me closer to the ground
Hold me closer to the ground`

export interface LyricLabProps {
  /** Resolved on the server — this tree is all client components. */
  t: Dictionary['lyrics']
  /** True when the deployment has an LLM key. Gates recognition and the chat. */
  assistantEnabled: boolean
  /** True when the deployment has a YouTube Data API key. */
  youtubeEnabled: boolean
}

export function LyricLab({ assistantEnabled, youtubeEnabled, t }: LyricLabProps) {
  const player = usePlayer()
  const [lyrics, setLyrics] = useState('')
  const [result, setResult] = useState<MatchResponse | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [previewBeat, setPreviewBeat] = useState<BeatMatch | null>(null)
  const [recognition, setRecognition] = useState<Recognition | null>(null)
  const [recognising, setRecognising] = useState(false)
  const [recognitionError, setRecognitionError] = useState<string | null>(null)
  /**
   * Bumped on every successful match, and used as the YouTube panel's key.
   *
   * That panel holds its own results, which are derived entirely from the lyric
   * that produced them. Without a remount, pasting a second lyric leaves the
   * first one's beats sitting on screen under the new analysis — stale results
   * that look current. The chat is deliberately *not* keyed: its history is the
   * writer's own words, and discarding those silently is worse than carrying
   * them over, since every turn resends the current lyric anyway.
   */
  const [runId, setRunId] = useState(0)

  async function analyse() {
    setError(null)
    setPending(true)
    try {
      setResult(await sendJson<MatchResponse>('/api/lyrics/match', 'POST', { lyrics }))
      // A previous reading belongs to previous lyrics. Leaving it on screen
      // would attribute one lyric's mood to another's words.
      setRecognition(null)
      setRecognitionError(null)
      setRunId((current) => current + 1)
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setPending(false)
    }
  }

  async function recognise() {
    setRecognitionError(null)
    setRecognising(true)
    try {
      const response = await sendJson<{ recognition: Recognition }>(
        '/api/lyrics/recognise',
        'POST',
        { lyrics },
      )
      setRecognition(response.recognition)
    } catch (cause) {
      setRecognitionError(errorMessage(cause))
    } finally {
      setRecognising(false)
    }
  }

  function playBeat(beat: BeatMatch) {
    if (!beat.previewUrl) return
    setPreviewBeat(beat)
    player.playTrack({
      id: beat.trackId,
      slug: beat.slug,
      title: beat.title,
      producerHandle: beat.producerHandle,
      producerName: beat.producerName,
      artworkUrl: beat.artworkUrl,
      previewUrl: beat.previewUrl,
      durationSeconds: null,
      waveformPeaks: null,
      fromPriceMinor: beat.fromPriceMinor,
      currency: beat.currency ?? 'EUR',
    })
  }

  return (
    <>
      <section className="mb-8">
        <label htmlFor="lyrics" className="visually-hidden">
          Your lyrics
        </label>
        <textarea
          id="lyrics"
          value={lyrics}
          onChange={(event) => setLyrics(event.target.value.slice(0, 8000))}
          rows={10}
          placeholder={"Paste your lyrics here.\n\nBlank lines between sections help — a block that repeats is read as the chorus."}
          className="w-full resize-y rounded-[var(--radius-card)] border p-4 font-mono text-sm outline-none"
          style={{
            borderColor: 'var(--border-subtle)',
            backgroundColor: 'var(--surface-raised)',
            color: 'var(--text-primary)',
          }}
        />

        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={analyse}
            disabled={pending || lyrics.trim().length < 40}
            className="rounded-[var(--radius-control)] px-5 py-2.5 text-sm font-semibold disabled:opacity-50"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
          >
            {pending ? 'Reading…' : 'Find beats for this'}
          </button>
          <button
            type="button"
            onClick={() => setLyrics(EXAMPLE)}
            className="text-sm underline"
            style={{ color: 'var(--text-secondary)' }}
          >
            Use an example
          </button>
          <span className="ml-auto text-xs tabular-nums" style={{ color: 'var(--text-muted)' }}>
            {lyrics.trim().length}/8000
          </span>
        </div>

        {error ? (
          <p className="mt-3 text-sm" role="alert" style={{ color: 'var(--color-danger-500)' }}>
            {error}
          </p>
        ) : null}
      </section>

      {result ? (
        <>
          <Analysis analysis={result.analysis} />

          {assistantEnabled ? (
            recognition ? (
              <LyricRecognitionPanel data={recognition} t={t} />
            ) : (
              <section className="mb-10">
                <div
                  className="rounded-[var(--radius-card)] border p-4"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <p className="mb-3 text-sm" style={{ color: 'var(--text-secondary)' }}>
                    Everything above was counted from your text. An assistant can also read it —
                    what language it is in, what it is about, whether it sits as rapped or sung, and
                    whether the lines look like an already-released song. That sends your lyrics to
                    OpenAI for one request.
                  </p>
                  <button
                    type="button"
                    onClick={() => void recognise()}
                    disabled={recognising}
                    className="rounded-[var(--radius-control)] px-4 py-2 text-sm font-semibold disabled:opacity-50"
                    style={{ backgroundColor: 'var(--secondary-soft)', color: 'var(--secondary)' }}
                  >
                    {recognising ? 'Reading…' : 'Read it with the assistant'}
                  </button>
                  {recognitionError ? (
                    <p
                      className="mt-3 text-sm"
                      role="alert"
                      style={{ color: 'var(--color-danger-500)' }}
                    >
                      {recognitionError}
                    </p>
                  ) : null}
                </div>
              </section>
            )
          ) : null}

          <section className="mb-10">
            <h2 className="heading-rule mb-4 text-sm font-semibold" style={{ color: 'var(--text-muted)' }}>
              Beats that fit
            </h2>
            {result.beats.length === 0 ? (
              <Empty>Nothing in the catalogue lines up with this yet.</Empty>
            ) : (
              <ul className="grid gap-3 sm:grid-cols-2">
                {result.beats.map((beat) => (
                  <li
                    key={beat.trackId}
                    className="edge-light flex gap-3 rounded-[var(--radius-card)] border p-3"
                    style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
                  >
                    <button
                      type="button"
                      onClick={() => playBeat(beat)}
                      className="size-16 shrink-0 overflow-hidden rounded-md"
                      style={{ backgroundColor: 'var(--surface-inset)' }}
                      aria-label={`Play ${beat.title}`}
                    >
                      {beat.artworkUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element -- already-sized local artwork
                        <img src={beat.artworkUrl} alt="" className="duotone size-full object-cover" />
                      ) : null}
                    </button>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-2">
                        <Link
                          href={`/beats/${beat.slug}`}
                          className="truncate text-sm font-semibold hover:underline"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          {beat.title}
                        </Link>
                        <span
                          className="shrink-0 font-mono text-[11px] tabular-nums"
                          style={{ color: 'var(--accent)' }}
                          title="Relative ranking, not a probability"
                        >
                          {beat.score}
                        </span>
                      </div>
                      <Link
                        href={`/u/${beat.producerHandle}`}
                        className="block truncate text-xs hover:underline"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        {beat.producerName}
                      </Link>

                      <ul className="mt-1.5 flex flex-col gap-0.5">
                        {beat.reasons.map((reason) => (
                          <li key={reason} className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            · {reason}
                          </li>
                        ))}
                      </ul>

                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => playBeat(beat)}
                          className="rounded-full px-2.5 py-1 text-[11px] font-medium"
                          style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
                        >
                          Hear it
                        </button>
                        {beat.fromPriceMinor !== null ? (
                          <Link
                            href={`/beats/${beat.slug}`}
                            className="text-[11px] font-semibold"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            {formatMoneyCompact(beat.fromPriceMinor, (beat.currency as Currency) || 'EUR')}+
                          </Link>
                        ) : null}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {previewBeat ? <Fit beat={previewBeat} lyrics={lyrics} /> : null}

          {youtubeEnabled ? (
            <YoutubeBeats key={runId} lyrics={lyrics} recognition={recognition} t={t} />
          ) : null}

          {assistantEnabled ? <LyricChat lyrics={lyrics} t={t} /> : null}

          <section className="mb-10">
            <h2 className="heading-rule mb-4 text-sm font-semibold" style={{ color: 'var(--text-muted)' }}>
              {t.producersTitle}
            </h2>
            {result.producers.length === 0 ? (
              <Empty>No producer on the platform has released in this territory yet.</Empty>
            ) : (
              <ul className="grid gap-3 sm:grid-cols-2">
                {result.producers.map((producer) => (
                  <li
                    key={producer.handle}
                    className="edge-light flex gap-3 rounded-[var(--radius-card)] border p-3"
                    style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
                  >
                    <Link
                      href={`/u/${producer.handle}`}
                      className="size-12 shrink-0 overflow-hidden rounded-full"
                      style={{ backgroundColor: 'var(--surface-inset)' }}
                    >
                      {producer.avatarUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element -- already-sized local avatar
                        <img src={producer.avatarUrl} alt="" className="duotone size-full object-cover" />
                      ) : null}
                    </Link>
                    <div className="min-w-0 flex-1">
                      <Link
                        href={`/u/${producer.handle}`}
                        className="block truncate text-sm font-semibold hover:underline"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        {producer.displayName}
                      </Link>
                      <span className="block truncate text-xs" style={{ color: 'var(--text-muted)' }}>
                        {producer.city ?? `@${producer.handle}`}
                      </span>
                      <ul className="mt-1.5 flex flex-col gap-0.5">
                        {producer.reasons.map((reason) => (
                          <li key={reason} className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            · {reason}
                          </li>
                        ))}
                      </ul>
                      {producer.matchingTrackTitles.length > 0 ? (
                        <p className="mt-1 text-[11px] italic" style={{ color: 'var(--text-secondary)' }}>
                          e.g. {producer.matchingTrackTitles.join(', ')}
                        </p>
                      ) : null}
                      <Link
                        href={`/u/${producer.handle}`}
                        className="mt-2 inline-block rounded-full px-2.5 py-1 text-[11px] font-semibold"
                        style={{ backgroundColor: 'var(--secondary-soft)', color: 'var(--secondary)' }}
                      >
                        Message them
                      </Link>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section
            className="mb-10 rounded-[var(--radius-card)] border p-4"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <h2 className="mb-2 text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              {t.whatItDoes}
            </h2>
            <ul className="flex flex-col gap-1.5">
              {result.limitations.map((line) => (
                <li key={line} className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                  · {line}
                </li>
              ))}
            </ul>
          </section>
        </>
      ) : null}
    </>
  )
}

function Analysis({ analysis }: { analysis: Analysis }) {
  return (
    <section className="mb-10">
      <h2 className="heading-rule mb-4 text-sm font-semibold" style={{ color: 'var(--text-muted)' }}>
        What the words say
      </h2>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Estimated tempo" value={`${analysis.bpmRange.min}–${analysis.bpmRange.max}`} unit="BPM" />
        <Stat label="Syllables per line" value={analysis.density.toFixed(1)} />
        <Stat label="Lines" value={String(analysis.lineCount)} />
        <Stat label="Repetition" value={`${Math.round(analysis.repetitionRatio * 100)}%`} />
      </div>

      {analysis.moods.length > 0 ? (
        <div className="mt-4 flex flex-wrap gap-2">
          {analysis.moods.map((mood) => (
            <span
              key={mood.mood}
              className="rounded-full px-3 py-1 text-xs"
              style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
              title={mood.matched.length > 0 ? `From: ${mood.matched.join(', ')}` : undefined}
            >
              {mood.mood}
              {mood.matched.length > 0 ? (
                <span className="ml-1.5 opacity-70">{mood.matched.slice(0, 2).join(', ')}</span>
              ) : null}
            </span>
          ))}
        </div>
      ) : null}

      {analysis.themes.length > 0 ? (
        <p className="mt-3 text-xs" style={{ color: 'var(--text-secondary)' }}>
          Themes: {analysis.themes.join(', ')}
        </p>
      ) : null}

      <ul className="mt-3 flex flex-col gap-1">
        {analysis.notes.map((note) => (
          <li key={note} className="text-xs" style={{ color: 'var(--text-muted)' }}>
            · {note}
          </li>
        ))}
      </ul>
    </section>
  )
}

/**
 * How the words sit on the beat.
 *
 * Bars are derived from the beat's own BPM and each line's syllable count, so a
 * writer can see which lines are crowded before they book anyone. It is
 * arithmetic on real numbers, not a rendered vocal.
 */
function Fit({ beat, lyrics }: { beat: BeatMatch; lyrics: string }) {
  const bpm = beat.bpm ?? 90
  const secondsPerBar = (60 / bpm) * 4
  const lines = lyrics.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(0, 24)

  return (
    <section className="mb-10">
      <h2 className="heading-rule mb-4 text-sm font-semibold" style={{ color: 'var(--text-muted)' }}>
        How your words sit on “{beat.title}”
      </h2>
      <p className="mb-3 text-xs" style={{ color: 'var(--text-secondary)' }}>
        One line per bar at {bpm} BPM — {secondsPerBar.toFixed(1)}s a bar. Crowded lines are flagged;
        that is a delivery choice, not a mistake.
      </p>

      <ol
        className="overflow-hidden rounded-[var(--radius-card)] border"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        {lines.map((line, index) => {
          const syllables = countLineSyllables(line)
          // Above roughly 14 syllables in a bar the delivery has to be very fast.
          const crowded = syllables > 14
          return (
            <li
              key={index}
              className="flex items-center gap-3 border-t px-3 py-2 first:border-t-0"
              style={{
                borderColor: 'var(--border-subtle)',
                backgroundColor: index % 2 === 0 ? 'var(--surface-raised)' : 'transparent',
              }}
            >
              <span className="w-10 shrink-0 font-mono text-[10px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                {(index * secondsPerBar).toFixed(1)}s
              </span>
              <span className="min-w-0 flex-1 truncate text-sm" style={{ color: 'var(--text-primary)' }}>
                {line}
              </span>
              <span
                className="shrink-0 font-mono text-[10px] tabular-nums"
                style={{ color: crowded ? 'var(--color-warning-500)' : 'var(--text-muted)' }}
                title={crowded ? 'Tight for one bar at this tempo' : `${syllables} syllables`}
              >
                {syllables}
              </span>
            </li>
          )
        })}
      </ol>
    </section>
  )
}

function Stat({ label, value, unit }: { label: string; value: string; unit?: string }) {
  return (
    <div
      className="rounded-[var(--radius-card)] border p-3"
      style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
    >
      <p className="text-[10px] tracking-wide uppercase" style={{ color: 'var(--text-muted)' }}>
        {label}
      </p>
      <p className="text-lg font-semibold tabular-nums" style={{ color: 'var(--text-primary)' }}>
        {value}
        {unit ? <span className="ml-1 text-xs font-normal">{unit}</span> : null}
      </p>
    </div>
  )
}

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <p
      className="rounded-[var(--radius-card)] border p-6 text-center text-sm"
      style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
    >
      {children}
    </p>
  )
}
