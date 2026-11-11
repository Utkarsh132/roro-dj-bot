import { json, mutation, readParams, withRateLimit } from '@/lib/api'
import { getAuth } from '@/lib/auth'
import { unauthenticated } from '@/lib/errors'
import { admitUpload } from '@/lib/upload-admission'
import { strictObject, z } from '@/lib/validation'
import { completeUploadReservation } from '@/server/services/resumable-upload-service'

export const runtime = 'nodejs'
const params = strictObject({ id: z.string().cuid() })
export const POST = mutation(async (request, context: { params: Promise<{ id: string }> }) => {
  const auth = await getAuth(); if (!auth) throw unauthenticated()
  await withRateLimit('upload:status', auth.user.id)
  const { id } = await readParams(context.params, params)
  const release = admitUpload(auth.user.id)
  try { return json(await completeUploadReservation(auth, id, request.signal), { headers: { 'Cache-Control': 'private, no-store' } }) }
  finally { release() }
})
