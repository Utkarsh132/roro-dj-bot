'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'
import { Plus, X } from 'lucide-react'

/**
 * Story rail and viewer.
 *
 * A story is marked seen only when it is actually opened, and the endpoint is
 * idempotent, so the view count means "people who saw this" rather than "times
 * it was rendered".
 */

export interface StoryItem {
  id: string
  caption: string | null
  background: string
  imageUrl: string | null
  viewCount: number
  createdAt: string
  seen: boolean
}

export interface StoryRailItem {
  author: { id: string; handle: string; displayName: string; avatarUrl: string | null }
  stories: StoryItem[]
  hasUnseen: boolean
  isSelf: boolean
}

const BACKGROUNDS: Record<string, string> = {
  ember: 'linear-gradient(160deg, #5c3411, #f5a83c)',
  dusk: 'linear-gradient(160deg, #1d1830, #a983f0)',
  signal: 'linear-gradient(160deg, #12242b, #57d6c4)',
  rosewood: 'linear-gradient(160deg, #2e1319, #e87f8c)',
  basalt: 'linear-gradient(160deg, #1b1f2e, #9fb0ff)',
}

function readCsrfCookie(): string {
  const match = document.cookie.match(/(?:^|;\s*)roro_csrf=([^;]*)/)
  return match ? decodeURIComponent(match[1]) : ''
}

export function StoryRail({ rails, canPost }: { rails: StoryRailItem[]; canPost: boolean }) {
  const router = useRouter()
  const [openRail, setOpenRail] = useState<number | null>(null)
  const [index, setIndex] = useState(0)
  const [composing, setComposing] = useState(false)

  const rail = openRail === null ? null : rails[openRail]
  const story = rail?.stories[index] ?? null

  // Mark seen on open. Failures are swallowed: a missed view counter must never
  // stop someone reading a story.
  useEffect(() => {
    if (!story || story.seen) return
    void fetch(`/api/stories/${story.id}/seen`, {
      method: 'POST',
      headers: { 'x-roro-csrf': readCsrfCookie() },
    }).catch(() => undefined)
  }, [story])

  useEffect(() => {
    if (openRail === null) return
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') closeViewer()
      if (event.key === 'ArrowRight') next()
      if (event.key === 'ArrowLeft') setIndex((i) => Math.max(0, i - 1))
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  })

  function closeViewer() {
    setOpenRail(null)
    setIndex(0)
    router.refresh()
  }

  function next() {
    if (!rail) return
    if (index + 1 < rail.stories.length) {
      setIndex(index + 1)
      return
    }
    if (openRail !== null && openRail + 1 < rails.length) {
      setOpenRail(openRail + 1)
      setIndex(0)
      return
    }
    closeViewer()
  }

  if (rails.length === 0 && !canPost) return null

  return (
    <>
      <div className="scroll-x mb-5 flex gap-3 pb-1">
        {canPost ? (
          <button
            type="button"
            onClick={() => setComposing(true)}
            className="flex w-16 shrink-0 flex-col items-center gap-1.5"
          >
            <span
              className="flex size-16 items-center justify-center rounded-full border-2 border-dashed"
              style={{ borderColor: 'var(--border-strong)', color: 'var(--text-muted)' }}
            >
              <Plus className="size-5" />
            </span>
            <span className="truncate text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Add story
            </span>
          </button>
        ) : null}

        {rails.map((item, railIndex) => (
          <button
            key={item.author.id}
            type="button"
            onClick={() => {
              setOpenRail(railIndex)
              setIndex(0)
            }}
            className="flex w-16 shrink-0 flex-col items-center gap-1.5"
          >
            <span
              // An unseen ring is the whole point of a rail: it says where to
              // look next, and it rotates so the rail reads as live. Seen rails
              // fall back to a quiet static border.
              className={item.hasUnseen ? 'story-ring-live rounded-full p-[2px]' : 'rounded-full p-[2px]'}
              style={item.hasUnseen ? undefined : { background: 'var(--border-subtle)' }}
            >
              <span
                className="relative block size-14 overflow-hidden rounded-full border-2"
                style={{ borderColor: 'var(--surface-base)', backgroundColor: 'var(--surface-inset)' }}
              >
                {item.author.avatarUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element -- generated demo avatars are already sized
                  <img src={item.author.avatarUrl} alt="" className="duotone size-full object-cover" />
                ) : null}
              </span>
            </span>
            <span
              className="w-full truncate text-center text-[11px]"
              style={{ color: item.hasUnseen ? 'var(--text-primary)' : 'var(--text-muted)' }}
            >
              {item.isSelf ? 'You' : item.author.displayName.split(' ')[0]}
            </span>
          </button>
        ))}
      </div>

      {composing ? <StoryComposer onClose={() => setComposing(false)} /> : null}

      {rail && story ? (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center p-4"
          style={{ backgroundColor: 'oklch(0 0 0 / 0.85)' }}
          role="dialog"
          aria-modal="true"
          aria-label={`Story by ${rail.author.displayName}`}
        >
          <div className="relative flex w-full max-w-sm flex-col">
            <div className="mb-2 flex gap-1">
              {rail.stories.map((item, i) => (
                <span
                  key={item.id}
                  className="h-0.5 flex-1 rounded-full"
                  style={{ backgroundColor: i <= index ? 'white' : 'oklch(1 0 0 / 0.3)' }}
                />
              ))}
            </div>

            <div className="mb-3 flex items-center gap-2">
              <span className="size-8 overflow-hidden rounded-full bg-white/10">
                {rail.author.avatarUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element -- see above
                  <img src={rail.author.avatarUrl} alt="" className="size-full object-cover" />
                ) : null}
              </span>
              <span className="text-sm font-medium text-white">{rail.author.displayName}</span>
              <button
                type="button"
                onClick={closeViewer}
                className="ml-auto rounded-full p-1.5 text-white/80 hover:bg-white/10"
                aria-label="Close story"
              >
                <X className="size-5" />
              </button>
            </div>

            <button
              type="button"
              onClick={next}
              className="relative flex aspect-[9/16] w-full items-center justify-center overflow-hidden rounded-[var(--radius-card)] p-6 text-left"
              style={{ background: BACKGROUNDS[story.background] ?? BACKGROUNDS.ember }}
              aria-label="Next story"
            >
              {story.imageUrl ? (
                // eslint-disable-next-line @next/next/no-img-element -- see above
                <img src={story.imageUrl} alt="" className="absolute inset-0 size-full object-cover" />
              ) : null}
              {story.caption ? (
                <span className="relative text-center text-lg font-medium text-white drop-shadow">
                  {story.caption}
                </span>
              ) : null}
            </button>

            {rail.isSelf ? (
              <p className="mt-2 text-center text-xs text-white/70">
                {story.viewCount} {story.viewCount === 1 ? 'view' : 'views'}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  )
}

function StoryComposer({ onClose }: { onClose: () => void }) {
  const router = useRouter()
  const [caption, setCaption] = useState('')
  const [background, setBackground] = useState('ember')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit() {
    setPending(true)
    setError(null)
    try {
      const response = await fetch('/api/stories', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-roro-csrf': readCsrfCookie() },
        body: JSON.stringify({ caption: caption.trim(), background }),
      })
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: { message?: string } }
        setError(body.error?.message ?? 'Could not post that story.')
        return
      }
      onClose()
      router.refresh()
    } catch {
      setError('Could not reach the server.')
    } finally {
      setPending(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center p-4"
      style={{ backgroundColor: 'oklch(0 0 0 / 0.8)' }}
      role="dialog"
      aria-modal="true"
      aria-label="Add a story"
    >
      <div className="w-full max-w-sm">
        <div
          className="flex aspect-[9/16] w-full items-center justify-center rounded-[var(--radius-card)] p-6"
          style={{ background: BACKGROUNDS[background] ?? BACKGROUNDS.ember }}
        >
          <label htmlFor="story-caption" className="visually-hidden">
            Story caption
          </label>
          <textarea
            id="story-caption"
            value={caption}
            onChange={(event) => setCaption(event.target.value.slice(0, 280))}
            placeholder="Say something you would regret by morning…"
            rows={3}
            className="w-full resize-none bg-transparent text-center text-lg font-medium text-white outline-none placeholder:text-white/60"
          />
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          {Object.keys(BACKGROUNDS).map((key) => (
            <button
              key={key}
              type="button"
              onClick={() => setBackground(key)}
              aria-label={`${key} background`}
              aria-pressed={background === key}
              className="size-7 rounded-full border-2"
              style={{
                background: BACKGROUNDS[key],
                borderColor: background === key ? 'white' : 'transparent',
              }}
            />
          ))}
          <button
            type="button"
            onClick={onClose}
            className="ml-auto rounded-[var(--radius-control)] px-3 py-1.5 text-xs text-white/80"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={pending || caption.trim().length === 0}
            className="rounded-[var(--radius-control)] px-4 py-1.5 text-xs font-semibold disabled:opacity-50"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
          >
            {pending ? 'Sharing…' : 'Share story'}
          </button>
        </div>

        {error ? (
          <p className="mt-2 text-center text-xs" role="alert" style={{ color: 'var(--color-danger-500)' }}>
            {error}
          </p>
        ) : null}
        <p className="mt-2 text-center text-[11px] text-white/50">
          Gone in 24 hours. Like it never happened.
        </p>
      </div>
    </div>
  )
}
