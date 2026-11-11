import 'server-only'
import { rateLimited } from './errors'

export const UPLOAD_ADMISSION_LIMITS = { perProcess: 2, perUser: 1 } as const
let active = 0
const users = new Map<string, number>()

/** Reserve synchronously before any body read. Production needs equivalent
 * edge/shared admission too; these are deliberately honest process bounds. */
export function admitUpload(userId: string): () => void {
  const userActive = users.get(userId) ?? 0
  if (active >= UPLOAD_ADMISSION_LIMITS.perProcess || userActive >= UPLOAD_ADMISSION_LIMITS.perUser) {
    throw rateLimited(10, 'Another upload is in progress. Wait for it to finish and retry.')
  }
  active++; users.set(userId, userActive + 1)
  let released = false
  return () => {
    if (released) return
    released = true; active--
    const next = (users.get(userId) ?? 1) - 1
    if (next) users.set(userId, next); else users.delete(userId)
  }
}
