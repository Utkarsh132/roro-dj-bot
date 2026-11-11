import 'server-only'
import type { AssetPurpose } from '../../generated/prisma'
import { randomToken } from '../crypto'
import { getEnv } from '../env'
import { badRequest } from '../errors'
import { createLocalDriver } from './local-driver'
import { createS3Driver } from './s3-driver'
import { assertSafeStorageKey, sanitiseFilename, type StorageDriver } from './types'

/**
 * Storage entry point.
 *
 * Everything that touches bytes goes through `getStorage()`, so swapping MinIO
 * for another S3-compatible store — or for the filesystem in CI — is a config
 * change rather than a code change.
 */

export * from './types'
export {
  LOCAL_DOWNLOAD_PATH,
  LOCAL_UPLOAD_PATH,
  LocalStorageDriver,
  createLocalDriver,
  signLocalStorageUrl,
  verifyLocalStorageSignature,
  type LocalSignatureOperation,
} from './local-driver'
export { S3StorageDriver, createS3Driver } from './s3-driver'

let cached: StorageDriver | undefined

export function getStorage(): StorageDriver {
  if (!cached) {
    cached = getEnv().storage.driver === 's3' ? createS3Driver() : createLocalDriver()
  }
  return cached
}

/** Test-only: drop the memoised driver after changing env. */
export function resetStorageForTests(driver?: StorageDriver): void {
  cached = driver
}

const OWNER_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/

/**
 * Build the storage key for a new object.
 *
 * Three properties matter and each is deliberate:
 *
 *  * **Non-guessable** — a 96-bit random component means an object cannot be
 *    found by enumerating ids, so a misconfigured bucket policy is not instantly
 *    a full data breach.
 *  * **Collision-free** — the random component, not the filename, carries
 *    identity; two uploads of `master.wav` never overwrite each other.
 *  * **Traversal-proof** — the client filename is sanitised and the finished key
 *    is re-validated, so nothing derived from user input can escape the bucket.
 */
export function storageKeyFor(purpose: AssetPurpose, ownerId: string, filename?: string | null): string {
  if (typeof ownerId !== 'string' || !OWNER_SEGMENT.test(ownerId)) {
    throw badRequest('Invalid asset owner.', { ownerId })
  }
  if (typeof purpose !== 'string' || !/^[A-Z][A-Z_]*$/.test(purpose)) {
    throw badRequest('Invalid asset purpose.', { purpose })
  }

  const scope = purpose.toLowerCase().replace(/_/g, '-')
  const now = new Date()
  const year = String(now.getUTCFullYear())
  const month = String(now.getUTCMonth() + 1).padStart(2, '0')
  // Leading timestamp keeps a listing roughly chronological and guarantees the
  // segment starts with an alphanumeric, which the key grammar requires.
  const unique = `${now.getTime().toString(36)}-${randomToken(12)}`

  const key = `${scope}/${ownerId}/${year}/${month}/${unique}-${sanitiseFilename(filename)}`
  assertSafeStorageKey(key)
  return key
}
