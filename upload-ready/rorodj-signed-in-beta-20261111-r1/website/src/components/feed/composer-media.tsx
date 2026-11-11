'use client'

import { useRef, useState } from 'react'
import { ImagePlus, Music, X } from 'lucide-react'

/**
 * Image and track attachment for the composer.
 *
 * Images upload immediately to `/api/assets/upload` and the composer keeps only
 * the returned asset id — the browser never names a storage key or a URL, so a
 * post can only ever reference bytes the server accepted and processed (which
 * is also where EXIF gets stripped).
 */

export interface AttachedImage {
  assetId: string
  previewUrl: string
  name: string
}

export interface ComposerTrackOption {
  id: string
  title: string
}

function readCsrfCookie(): string {
  const match = document.cookie.match(/(?:^|;\s*)roro_csrf=([^;]*)/)
  return match ? decodeURIComponent(match[1]) : ''
}

export const MAX_IMAGES = 4

export function ComposerMedia({
  images,
  onImagesChange,
  tracks,
  trackId,
  onTrackChange,
}: {
  images: AttachedImage[]
  onImagesChange: (next: AttachedImage[]) => void
  tracks: ComposerTrackOption[]
  trackId: string | null
  onTrackChange: (id: string | null) => void
}) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pickingTrack, setPickingTrack] = useState(false)

  async function onFiles(files: FileList | null) {
    if (!files || files.length === 0) return
    setError(null)

    const room = MAX_IMAGES - images.length
    if (room <= 0) {
      setError(`You can attach at most ${MAX_IMAGES} images.`)
      return
    }

    setUploading(true)
    const added: AttachedImage[] = []

    try {
      for (const file of Array.from(files).slice(0, room)) {
        const form = new FormData()
        form.set('file', file)
        form.set('purpose', 'POST_IMAGE')
        form.set('visibility', 'PUBLIC')

        const response = await fetch('/api/assets/upload', {
          method: 'POST',
          headers: { 'x-roro-csrf': readCsrfCookie() },
          body: form,
        })

        if (!response.ok) {
          const body = (await response.json().catch(() => ({}))) as {
            error?: { message?: string }
          }
          // The API validates by decoding the bytes, so its message is specific
          // ("that file is not an image") and worth showing verbatim.
          setError(body.error?.message ?? 'That file could not be uploaded.')
          break
        }

        const body = (await response.json()) as {
          asset?: { id: string }
          variants?: Array<{ id: string }>
        }
        const assetId = body.asset?.id
        if (!assetId) {
          setError('The upload did not return an image.')
          break
        }

        added.push({
          assetId,
          previewUrl: URL.createObjectURL(file),
          name: file.name,
        })
      }

      if (added.length > 0) onImagesChange([...images, ...added])
    } catch {
      setError('Could not reach the server.')
    } finally {
      setUploading(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  function removeImage(assetId: string) {
    const target = images.find((image) => image.assetId === assetId)
    if (target) URL.revokeObjectURL(target.previewUrl)
    onImagesChange(images.filter((image) => image.assetId !== assetId))
  }

  const selectedTrack = tracks.find((track) => track.id === trackId) ?? null

  return (
    <div className="mt-2">
      {images.length > 0 ? (
        <div className="mb-2 flex flex-wrap gap-2">
          {images.map((image) => (
            <div
              key={image.assetId}
              className="relative size-20 overflow-hidden rounded-[var(--radius-control)] border"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- a local object URL for a file the user just picked */}
              <img src={image.previewUrl} alt={image.name} className="size-full object-cover" />
              <button
                type="button"
                onClick={() => removeImage(image.assetId)}
                className="absolute top-1 right-1 rounded-full p-0.5"
                style={{ backgroundColor: 'oklch(0 0 0 / 0.6)', color: 'white' }}
                aria-label={`Remove ${image.name}`}
              >
                <X className="size-3" />
              </button>
            </div>
          ))}
        </div>
      ) : null}

      {selectedTrack ? (
        <div
          className="mb-2 flex items-center gap-2 rounded-[var(--radius-control)] border px-3 py-2"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-inset)' }}
        >
          <Music className="size-4" style={{ color: 'var(--accent)' }} />
          <span className="min-w-0 flex-1 truncate text-xs" style={{ color: 'var(--text-primary)' }}>
            {selectedTrack.title}
          </span>
          <button
            type="button"
            onClick={() => onTrackChange(null)}
            aria-label="Remove attached track"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="size-3.5" />
          </button>
        </div>
      ) : null}

      {pickingTrack && !selectedTrack ? (
        <div className="mb-2">
          <label htmlFor="composer-track-pick" className="visually-hidden">
            Choose a track
          </label>
          <select
            id="composer-track-pick"
            defaultValue=""
            onChange={(event) => {
              onTrackChange(event.target.value || null)
              setPickingTrack(false)
            }}
            className="w-full rounded-[var(--radius-control)] border px-2 py-1.5 text-xs"
            style={{
              borderColor: 'var(--border-subtle)',
              backgroundColor: 'var(--surface-base)',
              color: 'var(--text-primary)',
            }}
          >
            <option value="">Select a track…</option>
            {tracks.map((track) => (
              <option key={track.id} value={track.id}>
                {track.title}
              </option>
            ))}
          </select>
        </div>
      ) : null}

      {error ? (
        <p className="mb-2 text-xs" role="alert" style={{ color: 'var(--color-danger-500)' }}>
          {error}
        </p>
      ) : null}

      <div className="flex items-center gap-1">
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/avif"
          multiple
          className="hidden"
          onChange={(event) => void onFiles(event.target.files)}
        />
        <IconButton
          label={uploading ? 'Uploading…' : 'Add photo'}
          disabled={uploading || images.length >= MAX_IMAGES}
          onClick={() => fileRef.current?.click()}
        >
          <ImagePlus className="size-4" />
        </IconButton>
        <IconButton
          label="Attach a track"
          disabled={tracks.length === 0 || Boolean(selectedTrack)}
          onClick={() => setPickingTrack((value) => !value)}
          title={tracks.length === 0 ? 'You have no published tracks yet' : undefined}
        >
          <Music className="size-4" />
        </IconButton>
      </div>

      {/* Ids only — the server resolves the bytes and checks ownership. */}
      {images.map((image) => (
        <input key={image.assetId} type="hidden" name="mediaAssetIds" value={image.assetId} />
      ))}
      {trackId ? <input type="hidden" name="trackId" value={trackId} /> : null}
    </div>
  )
}

function IconButton({
  label,
  disabled,
  onClick,
  title,
  children,
}: {
  label: string
  disabled?: boolean
  onClick: () => void
  title?: string
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={title ?? label}
      className="flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-xs transition-colors hover:bg-[var(--surface-inset)] disabled:opacity-40"
      style={{ color: 'var(--text-secondary)' }}
    >
      {children}
    </button>
  )
}
