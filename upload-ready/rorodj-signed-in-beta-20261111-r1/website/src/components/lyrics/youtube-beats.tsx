'use client'

import { useState } from 'react'
import type { Dictionary } from '@/lib/i18n/dictionaries/en'
import { errorMessage, sendJson } from '@/components/cart/cart-client'
import type { Recognition } from './lyric-recognition'

/**
 * Beats uploaded to YouTube that plausibly fit the lyric.
 *
 * A separate panel from "Beats that fit", and separate on purpose. Those are
 * listings on RORO: a named producer, a licence, a price in euro, an invoice.
 * These are strangers' uploads found by keyword search, and the difference is
 * the entire product — so it is stated here rather than left for a buyer to
 * discover after they have released something over one.
 *
 * Every link comes back from the YouTube Data API in the request that rendered
 * it. None of them is generated, because a generated video id is a dead link.
 */

interface YoutubeBeat {
  videoId: string
  title: string
  channelTitle: string
  url: string
  thumbnailUrl: string | null
  durationSeconds: number | null
  viewCount: number | null
  score: number
  reasons: string[]
}

interface YoutubeResponse {
  query: string
  videos: YoutubeBeat[]
  warnings: string[]
}

function formatDuration(seconds: number | null): string | null {
  if (seconds === null) return null
  const minutes = Math.floor(seconds / 60)
  const rest = Math.floor(seconds % 60)
  return `${minutes}:${String(rest).padStart(2, '0')}`
}

function formatViews(count: number | null): string | null {
  if (count === null) return null
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M views`
  if (count >= 1_000) return `${Math.round(count / 1_000)}K views`
  return `${count} views`
}

export function YoutubeBeats({
  lyrics,
  recognition,
  t,
}: {
  t: Dictionary['lyrics']
  lyrics: string
  recognition: Recognition | null
}) {
  const [result, setResult] = useState<YoutubeResponse | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function search() {
    setError(null)
    setPending(true)
    try {
      setResult(
        await sendJson<YoutubeResponse>('/api/lyrics/youtube', 'POST', {
          lyrics,
          // The model's reading is passed along so the search does not have to
          // pay for a second recognition call. The server treats it as a hint.
          ...(recognition
            ? {
                recognition: {
                  language: recognition.language,
                  moods: recognition.moods,
                  genres: recognition.genres,
                  searchKeywords: recognition.searchKeywords,
                  vocalStyle: recognition.vocalStyle,
                  bpmMin: recognition.bpmRange.min,
                  bpmMax: recognition.bpmRange.max,
                },
              }
            : {}),
        }),
      )
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setPending(false)
    }
  }

  return (
    <section className="mb-10">
      <h2 className="heading-rule mb-4 text-sm font-semibold" style={{ color: 'var(--text-muted)' }}>
        Beats on YouTube
      </h2>

      {result === null ? (
        <div
          className="rounded-[var(--radius-card)] border p-4"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <p className="mb-3 text-sm" style={{ color: 'var(--text-secondary)' }}>
            Search YouTube for uploaded beats in the tempo and mood these lines suggest. These are
            other people&rsquo;s uploads, with no licence RORO can stand behind — useful for finding
            a direction, not for releasing over.
          </p>
          <button
            type="button"
            onClick={() => void search()}
            disabled={pending}
            className="rounded-[var(--radius-control)] px-4 py-2 text-sm font-semibold disabled:opacity-50"
            style={{ backgroundColor: 'var(--secondary-soft)', color: 'var(--secondary)' }}
          >
            {pending ? 'Searching…' : 'Search YouTube for matching beats'}
          </button>
        </div>
      ) : (
        <>
          <p className="mb-3 text-xs" style={{ color: 'var(--text-muted)' }}>
            Searched for <span className="font-mono">{result.query}</span> ·{' '}
            <button
              type="button"
              onClick={() => void search()}
              disabled={pending}
              className="underline disabled:opacity-50"
            >
              {pending ? 'Searching…' : 'Search again'}
            </button>
          </p>

          {result.videos.length === 0 ? (
            <p
              className="rounded-[var(--radius-card)] border p-6 text-center text-sm"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
            >
              {t.youtubeEmpty}
            </p>
          ) : (
            <ul className="grid gap-3 sm:grid-cols-2">
              {result.videos.map((video) => {
                const duration = formatDuration(video.durationSeconds)
                const views = formatViews(video.viewCount)
                return (
                  <li
                    key={video.videoId}
                    className="edge-light flex gap-3 rounded-[var(--radius-card)] border p-3"
                    style={{
                      borderColor: 'var(--border-subtle)',
                      backgroundColor: 'var(--surface-raised)',
                    }}
                  >
                    <a
                      href={video.url}
                      target="_blank"
                      rel="noopener noreferrer nofollow"
                      className="size-16 shrink-0 overflow-hidden rounded-md"
                      style={{ backgroundColor: 'var(--surface-inset)' }}
                      aria-label={`Open ${video.title} on YouTube`}
                    >
                      {video.thumbnailUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element -- remote thumbnail on a third-party host
                        <img
                          src={video.thumbnailUrl}
                          alt=""
                          loading="lazy"
                          className="size-full object-cover"
                        />
                      ) : null}
                    </a>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-2">
                        <a
                          href={video.url}
                          target="_blank"
                          rel="noopener noreferrer nofollow"
                          className="line-clamp-2 text-sm font-semibold hover:underline"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          {video.title}
                        </a>
                        <span
                          className="shrink-0 font-mono text-[11px] tabular-nums"
                          style={{ color: 'var(--secondary)' }}
                          title="Relative ranking within these results, not a probability"
                        >
                          {video.score}
                        </span>
                      </div>

                      <p className="truncate text-xs" style={{ color: 'var(--text-secondary)' }}>
                        {video.channelTitle}
                        {duration ? ` · ${duration}` : ''}
                        {views ? ` · ${views}` : ''}
                      </p>

                      <ul className="mt-1.5 flex flex-col gap-0.5">
                        {video.reasons.map((reason) => (
                          <li key={reason} className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            · {reason}
                          </li>
                        ))}
                      </ul>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}

          <div
            className="mt-4 rounded-[var(--radius-card)] border p-3"
            style={{ borderColor: 'var(--color-warning-500)' }}
          >
            <p className="mb-1.5 text-xs font-semibold" style={{ color: 'var(--color-warning-500)' }}>
              {t.youtubeBefore}
            </p>
            <ul className="flex flex-col gap-1">
              {result.warnings.map((warning) => (
                <li key={warning} className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                  · {warning}
                </li>
              ))}
            </ul>
          </div>
        </>
      )}

      {error ? (
        <p className="mt-2 text-sm" role="alert" style={{ color: 'var(--color-danger-500)' }}>
          {error}
        </p>
      ) : null}
    </section>
  )
}
