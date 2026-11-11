import { edgeCountry, json, mutation, readJson, withRateLimit } from '@/lib/api'
import { getCurrentUser, visitorKey } from '@/lib/auth'
import { rateLimitVisitorKey } from '@/lib/rate-limit-identity'
import { cuid, strictObject, z } from '@/lib/validation'
import { recordPlay } from '@/server/services/play-service'

/**
 * Report a play.
 *
 * The listener identity is never in the body. `visitorKey()` derives it
 * server-side from the session, or from a pseudonymised IP + user-agent for a
 * signed-out visitor — so a client cannot forge a fresh listener per request
 * and inflate a track's play count, and no raw IP is written anywhere.
 */
const bodySchema = strictObject({
  trackId: cuid,
  secondsPlayed: z.number().min(0).max(86_400),
  source: z.string().trim().max(40).optional(),
})

export const POST = mutation(async (request) => {
  const listenerKey = await visitorKey()
  await withRateLimit('play:report', await rateLimitVisitorKey())

  const input = await readJson(request, bodySchema)
  const actor = await getCurrentUser()

  const result = await recordPlay(actor, {
    trackId: input.trackId,
    listenerKey,
    secondsPlayed: input.secondsPlayed,
    source: input.source ?? null,
    // From the edge proxy, not the body.
    countryCode: edgeCountry(request),
  })

  return json(result)
})
