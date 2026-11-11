'use server'

import { revalidatePath } from 'next/cache'
import { requireUser } from '@/lib/auth'
import { toAppError } from '@/lib/errors'
import { queueTrackAudio } from '@/server/services/audio-service'
import { setLicenceOptions, type LicenceOptionInput } from '@/server/services/licence-service'

/**
 * The two track mutations that have no HTTP route.
 *
 * Creating a track, uploading an asset and publishing all have API endpoints,
 * and the browser calls those with the shared CSRF helper. Attaching audio and
 * pricing licence tiers do not, so they are server actions here: the alternative
 * would be a client that cannot finish the job it started.
 *
 * Both re-derive the actor from the session and hand the real work to the
 * service, which owns the ownership predicate. Nothing below trusts a producer
 * id, a status or a price from the form.
 */

export interface ActionResult {
  ok: boolean
  message: string
  /** Populated on success where the caller needs it (e.g. a fresh slug). */
  detail?: Record<string, string | number>
}

function failure(error: unknown): ActionResult {
  return { ok: false, message: toAppError(error).message }
}

/**
 * Generate the public preview for a track's uploaded master.
 *
 * The shared service streams the master to scratch space, generates the preview,
 * and confirms the stored bytes before finalizing the ready references.
 */
export async function attachTrackAudioAction(
  trackId: string,
  masterAssetId: string,
): Promise<ActionResult> {
  try {
    const actor = await requireUser()
    const result = await queueTrackAudio(actor, trackId, masterAssetId)

    revalidatePath('/app/tracks')
    return {
      ok: true,
      message: 'Audio queued. Your existing preview stays available while the new preview is prepared.',
      detail: { jobId: result.jobId, audioVersion: result.audioVersion },
    }
  } catch (error) {
    const message = toAppError(error).message
    return { ok: false, message }
  }
}

/**
 * Replace a track's licence tiers.
 *
 * Prices arrive as integer minor units — the form converted them once, on the
 * way in. `null` and `0` limits are passed through unchanged, because they are
 * two different promises to a buyer and collapsing them would rewrite the deal.
 */
export async function setTrackLicenceOptionsAction(
  trackId: string,
  options: LicenceOptionInput[],
): Promise<ActionResult> {
  try {
    const actor = await requireUser()
    const saved = await setLicenceOptions(actor, trackId, options)
    revalidatePath('/app/tracks')
    return {
      ok: true,
      message: saved.length === 1 ? '1 licence tier saved.' : `${saved.length} licence tiers saved.`,
      detail: { count: saved.length },
    }
  } catch (error) {
    return failure(error)
  }
}
