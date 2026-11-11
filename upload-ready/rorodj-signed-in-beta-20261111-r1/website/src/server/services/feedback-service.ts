import 'server-only'
import { createHash } from 'node:crypto'
import { db, type DbClient, Prisma } from '@/lib/db'
import { getEnv } from '@/lib/env'
import { conflict, forbidden, notFound } from '@/lib/errors'
import type { SessionUser } from '@/lib/auth'
import { strictObject, text, z } from '@/lib/validation'

export const feedbackSchema = strictObject({
  submissionKey: z.uuid(), category: z.enum(['BUG', 'IDEA', 'NEW_PAGE', 'USABILITY', 'OTHER']),
  title: text(120, 3), description: text(4000, 10),
  pagePath: z.string().trim().max(300).refine(value => !value || /^\/(?!\/)[^?#\\\s]*$/.test(value), 'Use a page path such as /lyrics, without query strings.').optional(),
  steps: text(1500, 0).optional(), expected: text(1500, 0).optional(), device: text(160, 0).optional(),
  website: z.literal('').optional(),
})
export type FeedbackInput = z.infer<typeof feedbackSchema>
export const feedbackFilters = strictObject({
  status: z.enum(['OPEN', 'IN_REVIEW', 'PLANNED', 'DONE', 'DECLINED']).optional(),
  category: z.enum(['BUG', 'IDEA', 'NEW_PAGE', 'USABILITY', 'OTHER']).optional(),
  cursor: z.string().max(64).optional(),
})

export function canReviewFeedback(actor: SessionUser | null): boolean {
  return !!actor && (actor.staffRole === 'ADMIN' || getEnv().feedbackReviewerUserIds.includes(actor.id))
}
function requireReviewer(actor: SessionUser) {
  if (!canReviewFeedback(actor)) throw forbidden('Feedback is private to authorised RORO reviewers.')
}

export async function submitFeedback(actor: SessionUser | null, input: FeedbackInput, client: DbClient = db) {
  // Parse again at the service boundary; direct callers cannot invent status,
  // reviewer IDs or submitter identity. The only identity comes from auth.
  const data = feedbackSchema.parse(input)
  const { submissionKey, ...content } = data
  delete content.website
  const submitterUserId = actor?.id ?? null
  const submissionHash = createHash('sha256').update(JSON.stringify({ ...content, submitterUserId })).digest('hex')
  const sameReceipt = (saved: { id: string; submissionHash: string; submitterUserId: string | null }) => {
    if (saved.submissionHash !== submissionHash || saved.submitterUserId !== submitterUserId) throw conflict('This submission reference was already used. Start a new submission; your text is retained.')
    return { id: saved.id, accepted: true as const }
  }
  const existing = await client.feedback.findUnique({ where: { submissionKey }, select: { id: true, submissionHash: true, submitterUserId: true } })
  if (existing) return sameReceipt(existing)
  try {
    const saved = await client.feedback.create({ data: { ...content, submissionKey, submissionHash, submitterUserId,
      pagePath: content.pagePath || null, steps: content.steps || null, expected: content.expected || null, device: content.device || null }, select: { id: true } })
    return { id: saved.id, accepted: true as const }
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error
    const saved = await client.feedback.findUnique({ where: { submissionKey }, select: { id: true, submissionHash: true, submitterUserId: true } })
    if (!saved) throw error
    return sameReceipt(saved)
  }
}

export async function listFeedback(actor: SessionUser, filters: z.infer<typeof feedbackFilters>, client: DbClient = db) {
  requireReviewer(actor); const parsed = feedbackFilters.parse(filters)
  const where = { ...(parsed.status ? { status: parsed.status } : {}), ...(parsed.category ? { category: parsed.category } : {}) }
  if (parsed.cursor && !await client.feedback.findFirst({ where: { ...where, id: parsed.cursor }, select: { id: true } })) throw notFound('Feedback page is unavailable.')
  const rows = await client.feedback.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 21,
    ...(parsed.cursor ? { cursor: { id: parsed.cursor }, skip: 1 } : {}),
    select: { id: true, category: true, status: true, title: true, description: true, pagePath: true,
      steps: true, expected: true, device: true, createdAt: true } })
  return { feedback: rows.slice(0, 20), nextCursor: rows.length > 20 ? rows[19].id : null }
}

export async function setFeedbackStatus(actor: SessionUser, id: string, status: z.infer<typeof feedbackFilters>['status'], client: DbClient = db) {
  requireReviewer(actor)
  if (!status) throw forbidden('A feedback status is required.')
  feedbackFilters.parse({ status })
  const result = await client.feedback.updateMany({ where: { id }, data: { status } })
  if (!result.count) throw notFound('Feedback is unavailable.')
  return { updated: true }
}
