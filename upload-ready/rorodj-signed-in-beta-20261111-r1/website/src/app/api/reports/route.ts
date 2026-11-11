import { created, mutation, readJson } from '@/lib/api'
import { requireUser } from '@/lib/auth'
import { optionalText, strictObject, z } from '@/lib/validation'
import { reportContent } from '@/server/services/moderation-service'

/**
 * Report content or an account.
 *
 * The reporter is the session user and the status is always OPEN — neither is
 * accepted from the client, so a report cannot arrive pre-dismissed or
 * attributed to somebody else. The service checks the subject actually exists
 * before recording anything.
 */
const bodySchema = strictObject({
  subject: z.enum(['USER', 'TRACK', 'POST', 'COMMENT', 'MESSAGE', 'SERVICE']),
  subjectId: z.string().min(1).max(64),
  reason: z.enum([
    'SPAM',
    'HARASSMENT',
    'HATE_SPEECH',
    'SEXUAL_CONTENT',
    'IMPERSONATION',
    'COPYRIGHT',
    'FRAUD',
    'OFF_PLATFORM_PAYMENT',
    'OTHER',
  ]),
  details: optionalText(1000),
})

export const POST = mutation(async (request) => {
  const actor = await requireUser()
  const input = await readJson(request, bodySchema)
  const report = await reportContent(actor, { ...input, details: input.details ?? null })
  return created({ report: { id: report.id, status: report.status } })
})
