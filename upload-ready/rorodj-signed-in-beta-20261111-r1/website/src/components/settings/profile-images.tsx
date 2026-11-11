'use client'

import { useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { ImagePlus } from 'lucide-react'

/**
 * Avatar and cover uploads.
 *
 * Two steps on purpose: the file goes to `/api/assets/upload`, which validates
 * it by decoding the bytes and strips EXIF, then only the returned asset id is
 * attached to the profile. The browser never names a storage key, so a profile
 * can only ever point at an image the server accepted and processed.
 */

type Slot = 'avatar' | 'cover'

const SLOTS: Record<Slot, { purpose: string; label: string; hint: string; aspect: string }> = {
  avatar: {
    purpose: 'AVATAR',
    label: 'Profile picture',
    hint: 'Square works best. JPEG, PNG, WebP or AVIF.',
    aspect: 'aspect-square w-24 rounded-full',
  },
  cover: {
    purpose: 'COVER_IMAGE',
    label: 'Cover image',
    hint: 'Wide banner across the top of your storefront.',
    aspect: 'aspect-[4/1] w-full rounded-[var(--radius-card)]',
  },
}

function readCsrfCookie(): string {
  const match = document.cookie.match(/(?:^|;\s*)roro_csrf=([^;]*)/)
  return match ? decodeURIComponent(match[1]) : ''
}

export function ProfileImages({
  avatarUrl,
  coverUrl,
}: {
  avatarUrl: string | null
  coverUrl: string | null
}) {
  return (
    <div className="flex flex-col gap-6">
      <ImageSlot slot="cover" currentUrl={coverUrl} />
      <ImageSlot slot="avatar" currentUrl={avatarUrl} />
    </div>
  )
}

function ImageSlot({ slot, currentUrl }: { slot: Slot; currentUrl: string | null }) {
  const config = SLOTS[slot]
  const router = useRouter()
  const inputRef = useRef<HTMLInputElement>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)

  async function upload(file: File) {
    setBusy(true)
    setError(null)
    setDone(false)

    // Shown immediately so the change feels instant; replaced by the server's
    // processed version on refresh.
    const localPreview = URL.createObjectURL(file)
    setPreview(localPreview)

    try {
      const form = new FormData()
      form.set('file', file)
      form.set('purpose', config.purpose)
      form.set('visibility', 'PUBLIC')

      const uploaded = await fetch('/api/assets/upload', {
        method: 'POST',
        headers: { 'x-roro-csrf': readCsrfCookie() },
        body: form,
      })

      if (!uploaded.ok) {
        const body = (await uploaded.json().catch(() => ({}))) as { error?: { message?: string } }
        // The API decodes the file to check it, so its message is specific
        // ("that file is not an image we can process") and worth showing as-is.
        setError(body.error?.message ?? 'That file could not be uploaded.')
        setPreview(null)
        return
      }

      const { asset } = (await uploaded.json()) as { asset?: { id: string } }
      if (!asset?.id) {
        setError('The upload did not return an image.')
        setPreview(null)
        return
      }

      const attached = await fetch('/api/profile/images', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-roro-csrf': readCsrfCookie() },
        body: JSON.stringify({ slot, assetId: asset.id }),
      })

      if (!attached.ok) {
        const body = (await attached.json().catch(() => ({}))) as { error?: { message?: string } }
        setError(body.error?.message ?? 'Could not attach that image to your profile.')
        setPreview(null)
        return
      }

      setDone(true)
      router.refresh()
    } catch {
      setError('Could not reach the server.')
      setPreview(null)
    } finally {
      setBusy(false)
      if (inputRef.current) inputRef.current.value = ''
    }
  }

  const shown = preview ?? currentUrl

  return (
    <div>
      <p className="mb-1 text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
        {config.label}
      </p>
      <p className="mb-3 text-xs" style={{ color: 'var(--text-muted)' }}>
        {config.hint}
      </p>

      <div className="flex flex-wrap items-center gap-4">
        <div
          className={`overflow-hidden border ${config.aspect}`}
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-inset)' }}
        >
          {shown ? (
            // eslint-disable-next-line @next/next/no-img-element -- a local object URL or an already-sized processed asset
            <img src={shown} alt="" className="size-full object-cover" />
          ) : null}
        </div>

        <div className="flex flex-col gap-1">
          <input
            ref={inputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/avif"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0]
              if (file) void upload(file)
            }}
          />
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            disabled={busy}
            className="flex items-center gap-2 rounded-[var(--radius-control)] border px-3 py-2 text-sm font-medium disabled:opacity-60"
            style={{ borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
          >
            <ImagePlus className="size-4" />
            {busy ? 'Uploading…' : shown ? 'Replace' : 'Upload'}
          </button>

          {error ? (
            <p className="text-xs" role="alert" style={{ color: 'var(--color-danger-500)' }}>
              {error}
            </p>
          ) : null}
          {done ? (
            <p className="text-xs" role="status" style={{ color: 'var(--color-success-500)' }}>
              Saved.
            </p>
          ) : null}
        </div>
      </div>
    </div>
  )
}
