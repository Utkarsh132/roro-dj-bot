import { created, mutation, readJson, withRateLimit } from '@/lib/api'
import { getAuth } from '@/lib/auth'
import { unauthenticated } from '@/lib/errors'
import { strictObject, z } from '@/lib/validation'
import { createUploadReservation } from '@/server/services/resumable-upload-service'
import { STREAM_UPLOAD_PURPOSES } from '@/server/services/streamed-asset-service'

export const runtime = 'nodejs'
const schema = strictObject({ purpose: z.enum(STREAM_UPLOAD_PURPOSES), visibility: z.enum(['PRIVATE', 'RESTRICTED']),
  filename: z.string().min(1).max(255), byteSize: z.number().int().positive().safe(), sha256: z.string().regex(/^[a-f0-9]{64}$/i) })
export const POST = mutation(async request => {
  const auth = await getAuth(); if (!auth) throw unauthenticated()
  await withRateLimit('upload:asset', auth.user.id)
  return created({ upload: await createUploadReservation(auth, await readJson(request, schema)) })
})
