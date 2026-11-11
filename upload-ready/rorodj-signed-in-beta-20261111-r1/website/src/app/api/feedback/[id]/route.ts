import { json, mutation, readJson, readParams } from '@/lib/api'
import { requireUser } from '@/lib/auth'
import { strictObject, z } from '@/lib/validation'
import { setFeedbackStatus } from '@/server/services/feedback-service'
export const PATCH = mutation<{ id: string }>(async (request, context) => {
  const { id } = await readParams(context.params, strictObject({ id: z.string().min(1).max(64) }))
  const { status } = await readJson(request, strictObject({ status: z.enum(['OPEN','IN_REVIEW','PLANNED','DONE','DECLINED']) }))
  return json(await setFeedbackStatus(await requireUser(), id, status), { headers: { 'Cache-Control': 'private, no-store' } })
})
