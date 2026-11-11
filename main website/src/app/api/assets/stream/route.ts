import { created, mutation, readQuery, withRateLimit } from '@/lib/api'
import { getAuth } from '@/lib/auth'
import { AppError, badRequest, unauthenticated } from '@/lib/errors'
import { admitUpload } from '@/lib/upload-admission'
import { parseOrThrow, strictObject, z } from '@/lib/validation'
import { STREAM_UPLOAD_PURPOSES, streamAssetUpload } from '@/server/services/streamed-asset-service'

export const runtime = 'nodejs'
const schema = strictObject({ purpose: z.enum(STREAM_UPLOAD_PURPOSES), visibility: z.enum(['PRIVATE', 'RESTRICTED']) })
export const POST = mutation(async request => {
  const auth = await getAuth()
  if (!auth) throw unauthenticated()
  const fields = readQuery(request, schema)
  const rawName = request.headers.get('x-roro-upload-name')
  if (!rawName || rawName.length > 2048) throw badRequest('Provide the file name.')
  let name: string
  try { name = decodeURIComponent(rawName) } catch { throw badRequest('Invalid file name.') }
  const filename = parseOrThrow(z.string().min(1).max(255), name)
  const size = request.headers.get('x-roro-upload-size')
  if (!size || !/^\d+$/.test(size) || !Number.isSafeInteger(Number(size))) throw badRequest('Provide the exact file size.')
  if ((request.headers.get('content-type') ?? '').toLowerCase().startsWith('multipart/')) throw new AppError('UNSUPPORTED_MEDIA_TYPE', 'Send the file bytes directly.')
  await withRateLimit('upload:asset', auth.user.id)
  const release = admitUpload(auth.user.id)
  try { const uploaded = await streamAssetUpload(auth, request, { ...fields, filename, byteSize: Number(size) }); return created({ asset: uploaded.asset, variants: uploaded.variants }) }
  finally { release() }
})
