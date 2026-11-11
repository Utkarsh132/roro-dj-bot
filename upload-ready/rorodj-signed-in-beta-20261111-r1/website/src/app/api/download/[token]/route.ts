import { readParams, redirectTo, route, withRateLimit } from '@/lib/api'
import { getAuth, getWebsiteSession } from '@/lib/auth'
import { rateLimitVisitorKey } from '@/lib/rate-limit-identity'
import { unauthenticated } from '@/lib/errors'
import { strictObject, z } from '@/lib/validation'
import { redeemDownloadGrant } from '@/server/services/asset-service'

export const runtime = 'nodejs'

interface Params {
  token: string
}

const paramsSchema = strictObject({
  token: z.string().min(16).max(200),
})

/**
 * Redeem a download grant.
 *
 * The token is the authorisation — only its hash is stored, and redeeming it
 * spends one use inside a transaction, so a link with one use left cannot be
 * redeemed twice by two concurrent requests. The signed storage URL is minted
 * after the use is recorded and is never cached.
 */
export const GET = route<Params>(async (request, { params }) => {
  await withRateLimit('download:grant', await rateLimitVisitorKey())

  const { token } = await readParams(params, paramsSchema)
  const auth = await getAuth()
  if (!auth) throw unauthenticated()
  const session = await getWebsiteSession(auth.user.id, auth.sessionId)
  if (!session) throw unauthenticated()
  const redeemed = await redeemDownloadGrant(token, {
    userId: auth.user.id, sessionId: auth.sessionId, sessionExpiresAt: session.expiresAt,
  })

  return redirectTo(request, redeemed.url, 303)
})

// HEAD probes must not consume a paid download use.
export async function HEAD() { return new Response(null, { status: 405, headers: { Allow: 'GET' } }) }
