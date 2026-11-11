import { json, mutation, readParams, withRateLimit } from '@/lib/api'
import { getAuth } from '@/lib/auth'
import { AppError, badRequest, unauthenticated } from '@/lib/errors'
import { admitUpload } from '@/lib/upload-admission'
import { strictObject, z } from '@/lib/validation'
import { putUploadPart } from '@/server/services/resumable-upload-service'

export const runtime = 'nodejs'
const params = strictObject({ id: z.string().cuid(), number: z.coerce.number().int().min(0).max(255) })
function integer(request: Request, header: string): number {
  const text = request.headers.get(header)
  if (!text || !/^\d+$/.test(text) || !Number.isSafeInteger(Number(text))) throw badRequest('Provide the exact chunk offset and size.')
  return Number(text)
}
export const PUT = mutation(async (request, context: { params: Promise<{ id: string; number: string }> }) => {
  const auth = await getAuth(); if (!auth) throw unauthenticated()
  const { id, number } = await readParams(context.params, params)
  const input = { offset: integer(request, 'x-roro-upload-offset'), byteSize: integer(request, 'x-roro-upload-size'), sha256: request.headers.get('x-roro-upload-sha256') ?? '' }
  if ((request.headers.get('content-type') ?? '').toLowerCase().startsWith('multipart/')) throw new AppError('UNSUPPORTED_MEDIA_TYPE', 'Send chunk bytes directly.')
  await withRateLimit('upload:part', auth.user.id)
  const release = admitUpload(auth.user.id)
  try { return json({ upload: await putUploadPart(auth, id, number, request, input) }, { headers: { 'Cache-Control': 'private, no-store' } }) }
  finally { release() }
})
