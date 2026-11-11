import { json, route } from '@/lib/api'
import { readBoundedText } from '@/lib/request-body'
import { PUBLISHING_SIGNATURE_HEADER, acceptPublishingWebhook } from '@/lib/publishing/webhook'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const POST = route(async (request) => {
  const rawBody = await readBoundedText(request, { maxBytes: 1_048_576, deadlineMs: 15_000 })
  const recorded = await acceptPublishingWebhook(rawBody, request.headers.get(PUBLISHING_SIGNATURE_HEADER))
  return json({ received: true, duplicate: recorded.isDuplicate, eventId: recorded.eventId,
    outcome: recorded.status === 'PROCESSED' ? 'completed' : 'queued' },
    { status: recorded.status === 'PROCESSED' ? 200 : 202 })
})
