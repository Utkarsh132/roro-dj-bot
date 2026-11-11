import { json, mutation, readParams, route, withRateLimit } from '@/lib/api'
import { getAuth } from '@/lib/auth'
import { unauthenticated } from '@/lib/errors'
import { strictObject, z } from '@/lib/validation'
import { cancelUploadReservation, getUploadStatus } from '@/server/services/resumable-upload-service'

export const runtime = 'nodejs'
const params = strictObject({ id: z.string().cuid() })
export const GET = route(async (_request, context: { params: Promise<{ id: string }> }) => {
  const auth = await getAuth(); if (!auth) throw unauthenticated()
  await withRateLimit('upload:status', auth.user.id)
  const { id } = await readParams(context.params, params)
  return json({ upload: await getUploadStatus(auth, id) }, { headers: { 'Cache-Control': 'private, no-store' } })
})
export const DELETE = mutation(async (_request, context: { params: Promise<{ id: string }> }) => {
  const auth = await getAuth(); if (!auth) throw unauthenticated()
  await withRateLimit('upload:status', auth.user.id)
  const { id } = await readParams(context.params, params)
  return json({ upload: await cancelUploadReservation(auth, id) }, { headers: { 'Cache-Control': 'private, no-store' } })
})
