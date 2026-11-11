import { json, route } from '@/lib/api'
import { readBoundedText } from '@/lib/request-body'
import { WEBHOOK_SIGNATURE_HEADER, acceptPaymentWebhook } from '@/lib/payments/webhook'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Acknowledge only completed duplicates or transactionally recorded work. */
export const POST = route(async (request) => {
  const rawBody = await readBoundedText(request, { maxBytes: 1_048_576, deadlineMs: 15_000 })
  const signature = request.headers.get(WEBHOOK_SIGNATURE_HEADER) ?? request.headers.get('stripe-signature')
  const recorded = await acceptPaymentWebhook(rawBody, signature)
  return json({ received: true, duplicate: recorded.isDuplicate, eventId: recorded.eventId,
    outcome: recorded.status === 'PROCESSED' ? 'completed' : 'queued' },
    { status: recorded.status === 'PROCESSED' ? 200 : 202 })
})
