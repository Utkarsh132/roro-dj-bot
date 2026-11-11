import { relayDjRequest } from '@/lib/dj-bot-proxy'
import { assertCsrf, getAuth, getWebsiteSession } from '@/lib/auth'
import { djBridgeSecret } from '@/lib/dj-bot-trust'
import { djConnection } from '@/lib/dj-bot-connection'
import { assertCopilotAccess } from '@/lib/dj-copilot-access'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Context = { params: Promise<{ path: string[] }> }
async function relay(request: Request, context: Context) {
  return relayDjRequest(request, (await context.params).path, fetch, {
    authenticate: async () => {
      const auth = await getAuth()
      return auth ? { userId: auth.user.id, sessionId: auth.sessionId } : null
    },
    assertCsrf,
    isActive: async identity => Boolean(await getWebsiteSession(identity.userId, identity.sessionId)),
    assertCopilot: identity => assertCopilotAccess(identity.userId),
    secret: djBridgeSecret,
    connection: djConnection(),
  })
}

export { relay as GET, relay as POST, relay as DELETE }
