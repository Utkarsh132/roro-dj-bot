'use client'

import { useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'
import { createPostAction } from '@/app/feed/actions'
import { ComposerMedia, type AttachedImage } from './composer-media'
import { MUSIC_ROLES } from '@/lib/music-roles'

/**
 * The feed composer.
 *
 * Kinds that are about a track require one, which is why picking NEW_TRACK or
 * RELEASE reveals a track selector rather than letting the post be published and
 * rejected by the service afterwards.
 */

const KINDS = [
  { value: 'TEXT', label: 'Post' },
  { value: 'UPDATE', label: 'Update' },
  { value: 'NEW_TRACK', label: 'New track' },
  { value: 'RELEASE', label: 'Release' },
  { value: 'COLLAB_REQUEST', label: 'Looking for someone' },
  { value: 'AVAILABILITY', label: 'Available for work' },
] as const

const TRACK_KINDS = new Set(['NEW_TRACK', 'RELEASE'])
/** The two kinds where naming a role is the point of the post. */
const ROLE_KINDS = new Set(['COLLAB_REQUEST', 'AVAILABILITY'])

const VISIBILITIES = [
  { value: 'PUBLIC', label: 'Everyone' },
  { value: 'FOLLOWERS', label: 'Followers' },
  { value: 'CONNECTIONS', label: 'Connections' },
] as const

const MAX_BODY = 2000

export interface ComposerTrack {
  id: string
  title: string
}

export function PostComposer({
  displayName,
  tracks,
}: {
  displayName: string
  tracks: ComposerTrack[]
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [kind, setKind] = useState<string>('TEXT')
  const [body, setBody] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [images, setImages] = useState<AttachedImage[]>([])
  const [attachedTrackId, setAttachedTrackId] = useState<string | null>(null)
  const [roles, setRoles] = useState<string[]>([])

  const needsTrack = TRACK_KINDS.has(kind)
  const needsRoles = ROLE_KINDS.has(kind)
  const canPost =
    (body.trim().length > 0 || images.length > 0 || attachedTrackId !== null || needsTrack) &&
    // A "looking for someone" post with no role named is just a status update —
    // and it would never surface to the person who could answer it.
    (!needsRoles || roles.length > 0) &&
    !pending

  function onSubmit(formData: FormData) {
    setError(null)
    startTransition(async () => {
      const result = await createPostAction(formData)
      if (!result.ok) {
        setError(result.error ?? 'Could not publish that post.')
        return
      }
      setBody('')
      setKind('TEXT')
      setImages([])
      setAttachedTrackId(null)
      router.refresh()
    })
  }

  return (
    <form
      action={onSubmit}
      className="mb-6 rounded-[var(--radius-card)] border p-3"
      style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
    >
      <div className="flex gap-3">
        <span
          className="flex size-9 shrink-0 items-center justify-center rounded-full text-xs font-semibold"
          style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
          aria-hidden
        >
          {displayName.slice(0, 2).toUpperCase()}
        </span>

        <div className="min-w-0 flex-1">
          <label htmlFor="composer-body" className="visually-hidden">
            What are you making?
          </label>
          <textarea
            id="composer-body"
            name="body"
            value={body}
            onChange={(event) => setBody(event.target.value.slice(0, MAX_BODY))}
            rows={body.length > 90 ? 4 : 2}
            placeholder="What are you making? Go on, brag a bit."
            className="w-full resize-none bg-transparent text-sm outline-none"
            style={{ color: 'var(--text-primary)' }}
          />

          <ComposerMedia
            images={images}
            onImagesChange={setImages}
            tracks={tracks}
            trackId={attachedTrackId}
            onTrackChange={setAttachedTrackId}
          />

          {needsTrack && !attachedTrackId ? (
            <p className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>
              This post type is about a track — attach one with the music button.
            </p>
          ) : null}

          {needsRoles ? (
            <div className="mt-3">
              <p className="mb-2 text-xs font-medium" style={{ color: 'var(--text-primary)' }}>
                {kind === 'COLLAB_REQUEST'
                  ? 'Who are you looking for?'
                  : 'What are you available for?'}
              </p>
              {/* Named roles, not free text. A post that says "need someone for
                  my track" cannot reach the mastering engineers; one tagged
                  `mastering_engineer` can. */}
              <ul className="flex flex-wrap gap-1.5">
                {MUSIC_ROLES.map((role) => {
                  const on = roles.includes(role.key)
                  return (
                    <li key={role.key}>
                      <button
                        type="button"
                        aria-pressed={on}
                        title={role.blurb}
                        onClick={() =>
                          setRoles((current) =>
                            current.includes(role.key)
                              ? current.filter((k) => k !== role.key)
                              : [...current, role.key],
                          )
                        }
                        className="rounded-[var(--radius-pill)] border px-2.5 py-1 text-xs font-medium transition-colors"
                        style={{
                          borderColor: on ? 'var(--accent)' : 'var(--border-subtle)',
                          backgroundColor: on ? 'var(--accent)' : 'transparent',
                          color: on ? 'var(--accent-contrast)' : 'var(--text-secondary)',
                        }}
                      >
                        {role.label}
                      </button>
                    </li>
                  )
                })}
              </ul>
              {/* Submitted as repeated fields so the server action reads them
                  with getAll, the same way media ids are handled. */}
              {roles.map((key) => (
                <input key={key} type="hidden" name="seekingRoles" value={key} />
              ))}
              {roles.length === 0 ? (
                <p className="mt-1.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                  Pick at least one — it is how the right people find this.
                </p>
              ) : null}
            </div>
          ) : null}

          {error ? (
            <p className="mt-2 text-xs" role="alert" style={{ color: 'var(--color-danger-500)' }}>
              {error}
            </p>
          ) : null}

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <label htmlFor="composer-kind" className="visually-hidden">
              Post type
            </label>
            <select
              id="composer-kind"
              name="kind"
              value={kind}
              onChange={(event) => setKind(event.target.value)}
              className="rounded-full border px-2.5 py-1 text-xs"
              style={{
                borderColor: 'var(--border-subtle)',
                backgroundColor: 'var(--surface-inset)',
                color: 'var(--text-secondary)',
              }}
            >
              {KINDS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>

            <label htmlFor="composer-visibility" className="visually-hidden">
              Who can see this
            </label>
            <select
              id="composer-visibility"
              name="visibility"
              defaultValue="PUBLIC"
              className="rounded-full border px-2.5 py-1 text-xs"
              style={{
                borderColor: 'var(--border-subtle)',
                backgroundColor: 'var(--surface-inset)',
                color: 'var(--text-secondary)',
              }}
            >
              {VISIBILITIES.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>

            <span className="ml-auto text-xs tabular-nums" style={{ color: 'var(--text-muted)' }}>
              {body.length}/{MAX_BODY}
            </span>

            <button
              type="submit"
              disabled={!canPost || (needsTrack && tracks.length === 0)}
              className="rounded-[var(--radius-control)] px-4 py-1.5 text-xs font-semibold disabled:opacity-50"
              style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
            >
              {pending ? 'Posting…' : 'Post'}
            </button>
          </div>
        </div>
      </div>
    </form>
  )
}
