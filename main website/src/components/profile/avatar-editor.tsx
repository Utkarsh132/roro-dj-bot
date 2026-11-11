'use client'

import { useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Camera, Loader2 } from 'lucide-react'
import { Avatar } from '@/components/ui'

// Same local helper the settings form and the auth forms each carry. Three
// copies is not ideal, but hoisting it into a shared module is a change to
// three working files that has nothing to do with this feature.
function readCsrfCookie(): string {
  const match = document.cookie.match(/(?:^|;\s*)roro_csrf=([^;]*)/)
  return match ? decodeURIComponent(match[1]) : ''
}

/**
 * Your own profile picture, changed in place.
 *
 * Editing lived only in settings, so changing a photo meant leaving the page
 * that shows it. Every social product lets you tap your own picture and replace
 * it there, because that is where you are when you decide you want to — the
 * settings page is where you go when someone has told you to.
 *
 * The two-step upload is the same one the settings form uses: the file goes to
 * /api/assets/upload, which decodes and re-encodes it, then the returned asset
 * is attached to the profile. Deliberately not duplicated logic with a second
 * endpoint — one upload path means one place where validation, size limits and
 * image processing are enforced.
 *
 * Nothing here is rendered for a visitor. The parent only mounts it on your own
 * profile, and the endpoints check ownership again server-side regardless.
 */
export function AvatarEditor({
  name,
  src,
}: {
  name: string
  src: string | null
}) {
  const router = useRouter()
  const inputRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function upload(file: File) {
    setBusy(true)
    setError(null)
    // Shown straight away so the change feels immediate; the server's processed
    // version replaces it on refresh.
    setPreview(URL.createObjectURL(file))

    try {
      const form = new FormData()
      form.set('file', file)
      form.set('purpose', 'AVATAR')
      form.set('visibility', 'PUBLIC')

      const uploaded = await fetch('/api/assets/upload', {
        method: 'POST',
        headers: { 'x-roro-csrf': readCsrfCookie() },
        body: form,
      })
      if (!uploaded.ok) {
        const body = (await uploaded.json().catch(() => ({}))) as {
          error?: { message?: string }
        }
        // The API decodes the file to validate it, so its message is specific
        // and worth showing verbatim rather than replacing with a generic one.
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
        body: JSON.stringify({ slot: 'avatar', assetId: asset.id }),
      })
      if (!attached.ok) {
        const body = (await attached.json().catch(() => ({}))) as {
          error?: { message?: string }
        }
        setError(body.error?.message ?? 'Could not attach that image.')
        setPreview(null)
        return
      }

      router.refresh()
    } catch {
      setError('Could not reach the server.')
      setPreview(null)
    } finally {
      setBusy(false)
      if (inputRef.current) inputRef.current.value = ''
    }
  }

  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        disabled={busy}
        aria-label="Change your profile photo"
        className="group relative rounded-full"
      >
        <Avatar name={name} src={preview ?? src} size="lg" />

        {/* Always visible on touch, where there is no hover to reveal it. The
            camera badge is the affordance — without it the picture looks like
            a picture rather than a control. */}
        <span
          className="absolute right-0 bottom-0 flex size-7 items-center justify-center rounded-full transition-transform group-hover:scale-105"
          style={{
            backgroundColor: 'var(--accent)',
            color: 'var(--accent-contrast)',
            border: '2px solid var(--surface-base)',
          }}
        >
          {busy ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Camera className="size-3.5" />
          )}
        </span>
      </button>

      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) void upload(file)
        }}
      />

      {error && (
        <p className="max-w-[12rem] text-xs" style={{ color: 'var(--color-danger-500)' }}>
          {error}
        </p>
      )}
    </div>
  )
}
