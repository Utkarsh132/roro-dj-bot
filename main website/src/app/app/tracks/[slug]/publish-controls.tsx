'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { errorMessage, sendJson } from '@/components/cart/cart-client'
import { Button } from '@/components/ui'
import { attachTrackAudioAction } from '../actions'

/**
 * The two things a draft still needs doing, as buttons.
 *
 * Neither invents a reason. Publishing goes to the endpoint that owns the
 * transition and prints whatever it refuses with; preview generation returns the
 * processing error the audio pipeline produced. A generic "something went wrong"
 * here would hide the only sentence that tells the producer what to fix.
 */
export function PublishControls({
  slug,
  trackId,
  masterAssetId,
  canPublish,
  needsPreview,
}: {
  slug: string
  trackId: string
  masterAssetId: string | null
  canPublish: boolean
  needsPreview: boolean
}) {
  const router = useRouter()
  const [busy, setBusy] = useState<'publish' | 'preview' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  async function run(kind: 'publish' | 'preview') {
    setBusy(kind)
    setError(null)
    setNotice(null)
    try {
      if (kind === 'publish') {
        await sendJson(`/api/tracks/${slug}/publish`, 'POST')
        setNotice('Published. It is in the marketplace now.')
      } else {
        if (!masterAssetId) throw new Error('This track has no uploaded master to process.')
        const result = await attachTrackAudioAction(trackId, masterAssetId)
        if (!result.ok) throw new Error(result.message)
        setNotice(result.message)
      }
      router.refresh()
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        {needsPreview && masterAssetId ? (
          <Button
            type="button"
            variant="secondary"
            onClick={() => void run('preview')}
            isLoading={busy === 'preview'}
            loadingLabel="Processing audio"
          >
            Generate the preview
          </Button>
        ) : null}
        <Button
          type="button"
          onClick={() => void run('publish')}
          disabled={!canPublish || busy !== null}
          isLoading={busy === 'publish'}
          loadingLabel="Publishing"
        >
          Publish
        </Button>
      </div>

      {notice ? (
        <p role="status" className="text-sm font-medium" style={{ color: 'var(--color-success-600)' }}>
          {notice}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm font-medium" style={{ color: 'var(--color-danger-500)' }}>
          {error}
        </p>
      ) : null}
    </div>
  )
}
