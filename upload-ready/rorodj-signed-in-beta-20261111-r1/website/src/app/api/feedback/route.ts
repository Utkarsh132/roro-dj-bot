import { created, json, mutation, route, readJson, readQuery, withRateLimit } from '@/lib/api'
import { getCurrentUser, requireUser } from '@/lib/auth'
import { forbidden } from '@/lib/errors'
import { getEnv } from '@/lib/env'
import { resolveDjRequestOrigin } from '@/lib/dj-bot-connection'
import { rateLimitVisitorKey } from '@/lib/rate-limit-identity'
import { feedbackSchema, feedbackFilters, listFeedback, submitFeedback } from '@/server/services/feedback-service'

export const POST = mutation(async request => {
  const env = getEnv(); const configured = new URL(env.appUrl)
  const localPreview = ['development', 'demo', 'test'].includes(env.appEnv)
    && configured.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(configured.hostname)
  const ownOrigin = resolveDjRequestOrigin(request, { websiteOrigins: [configured.origin], upstreamOrigin: env.djUpstreamOrigin }, localPreview)
  if (!ownOrigin || request.headers.get('origin') !== ownOrigin || request.headers.get('sec-fetch-site') === 'cross-site') throw forbidden('Submit feedback from RORO.')
  const actor = await getCurrentUser()
  await withRateLimit('feedback:create', await rateLimitVisitorKey())
  if (actor) await withRateLimit('feedback:create', `account:${actor.id}`)
  const input = await readJson(request, feedbackSchema)
  return created({ feedback: await submitFeedback(actor, input) })
})
export const GET = route(async request => {
  const result = await listFeedback(await requireUser(), readQuery(request, feedbackFilters))
  return json(result, { headers: { 'Cache-Control': 'private, no-store' } })
})
