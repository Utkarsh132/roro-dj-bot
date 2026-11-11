import 'server-only'
import { AppError, badRequest } from './errors'
import { readBoundedBody, type BodyBounds } from './request-body'

/** Small multipart files only; large private files use raw streaming. */
export const MULTIPART_FILE_LIMIT = 16 * 1024 * 1024
export async function boundedMultipart(request: Request, options: BodyBounds): Promise<FormData> {
  const contentType = request.headers.get('content-type') ?? ''
  if (!/^multipart\/form-data\s*;/i.test(contentType)) throw new AppError('UNSUPPORTED_MEDIA_TYPE', 'Send this request as multipart/form-data.')
  const body = await readBoundedBody(request, { deadlineMs: 3 * 60_000, idleTimeoutMs: 30_000, ...options })
  request.signal.throwIfAborted()
  try { return await new Request(request.url, { method: 'POST', headers: { 'Content-Type': contentType }, body: Buffer.from(body) }).formData() }
  catch { throw badRequest('The upload is not valid multipart data.') }
}
