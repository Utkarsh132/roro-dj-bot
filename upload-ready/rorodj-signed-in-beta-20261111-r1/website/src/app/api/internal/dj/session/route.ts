import { getWebsiteSession } from '@/lib/auth'
import { verifyDjIntrospection } from '@/lib/dj-bot-trust'
import { djConnection, permittedDjOrigin } from '@/lib/dj-bot-connection'
import { readCopilotPolicy } from '@/lib/dj-copilot-access'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
const noStore = { 'Cache-Control': 'no-store' }

export async function POST(request: Request) {
  // This local-only server-to-server endpoint never authenticates a browser or
  // accepts a cookie/token as proof. A missing bridge key fails closed.
  if (!permittedDjOrigin(new URL(request.url), djConnection())) {
    return Response.json({ active: false }, { status: 403, headers: noStore })
  }
  try {
    const claims = verifyDjIntrospection(request.headers)
    if (!claims) return Response.json({ active: false }, { status: 401, headers: noStore })
    const session = await getWebsiteSession(claims.sub, claims.sid)
    if (!session) return Response.json({ active: false }, { headers: noStore })
    return Response.json({
      active: true, sub: claims.sub, sid: claims.sid,
      handle: session.user.handleDisplay || session.user.handle,
      expires_at: session.expiresAt.toISOString(),
      copilot: await readCopilotPolicy(claims.sub),
    }, { headers: noStore })
  } catch {
    return Response.json({ active: false }, { status: 503, headers: noStore })
  }
}
