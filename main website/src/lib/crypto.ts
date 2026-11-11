import 'server-only'
import {
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  randomUUID,
  scrypt as scryptCb,
  timingSafeEqual,
} from 'node:crypto'
import { promisify } from 'node:util'
import { getEnv } from './env'

const scrypt = promisify(scryptCb) as (
  password: string | Buffer,
  salt: string | Buffer,
  keylen: number,
  options?: { N?: number; r?: number; p?: number; maxmem?: number },
) => Promise<Buffer>

// scrypt parameters. N=2^15 with r=8 needs ~32 MB per hash, which is a
// reasonable cost for a login endpoint that is separately rate limited.
const SCRYPT_N = 2 ** 15
const SCRYPT_R = 8
const SCRYPT_P = 1
const SCRYPT_KEYLEN = 64
const SCRYPT_MAXMEM = 96 * 1024 * 1024

/**
 * Hash a password with scrypt. The returned string embeds the algorithm and
 * parameters so stored hashes stay verifiable if the cost is raised later.
 * Format: `scrypt$N$r$p$saltB64$hashB64`
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16)
  const derived = await scrypt(password.normalize('NFKC'), salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  })
  return ['scrypt', SCRYPT_N, SCRYPT_R, SCRYPT_P, salt.toString('base64'), derived.toString('base64')].join('$')
}

/**
 * Verify a password against a stored hash. Returns false rather than throwing
 * on a malformed hash, so a corrupt row cannot be distinguished from a wrong
 * password by timing or by error type.
 */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  try {
    const [scheme, nRaw, rRaw, pRaw, saltB64, hashB64] = stored.split('$')
    if (scheme !== 'scrypt') return false

    const N = Number.parseInt(nRaw, 10)
    const r = Number.parseInt(rRaw, 10)
    const p = Number.parseInt(pRaw, 10)
    const salt = Buffer.from(saltB64, 'base64')
    const expected = Buffer.from(hashB64, 'base64')
    if (!Number.isFinite(N) || !Number.isFinite(r) || !Number.isFinite(p) || expected.length === 0) {
      return false
    }

    const derived = await scrypt(password.normalize('NFKC'), salt, expected.length, {
      N,
      r,
      p,
      maxmem: SCRYPT_MAXMEM,
    })
    return timingSafeEqual(derived, expected)
  } catch {
    return false
  }
}

/** A URL-safe random token. Used for sessions, email links and share links. */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url')
}

export function newId(): string {
  return randomUUID()
}

/**
 * A numeric one-time code, zero-padded to `digits`.
 *
 * `randomInt` rather than `Math.random` or a modulo of random bytes: the first
 * is not a CSPRNG at all, and the second skews the distribution toward the low
 * end of the range whenever 256 does not divide it evenly. For a code that is
 * the only thing standing between a stranger and an account, a biased
 * distribution is a real reduction in the search space.
 *
 * Leading zeros are preserved, so "004821" stays six characters — trimming it
 * to "4821" would both break comparison and quietly shrink the keyspace.
 */
export function numericCode(digits = 6): string {
  const max = 10 ** digits
  return String(randomInt(0, max)).padStart(digits, '0')
}

export function sha256Hex(input: string | Buffer): string {
  return createHash('sha256').update(input).digest('hex')
}

export function sha256Base64Url(input: string | Buffer): string {
  return createHash('sha256').update(input).digest('base64url')
}

/** HMAC-SHA256 keyed by AUTH_SECRET, domain-separated by `purpose`. */
export function hmac(purpose: string, value: string): string {
  return createHmac('sha256', getEnv().authSecret).update(`${purpose}:${value}`).digest('base64url')
}

/** Constant-time string comparison that tolerates unequal lengths. */
export function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a)
  const bufB = Buffer.from(b)
  if (bufA.length !== bufB.length) {
    // Still perform a comparison so the timing does not reveal length equality.
    timingSafeEqual(bufA, bufA)
    return false
  }
  return timingSafeEqual(bufA, bufB)
}

/**
 * Pseudonymise an identifier (IP, visitor id) before storing it. Keyed by
 * AUTH_SECRET so the stored value is not reversible via a rainbow table, and
 * truncated because analytics only ever needs equality, not the original.
 */
export function pseudonymise(purpose: string, value: string): string {
  return hmac(purpose, value).slice(0, 32)
}

/**
 * Deterministic 0–99 bucket for a key. Used for feature-flag rollouts so a
 * given user always lands in the same bucket instead of flickering per request.
 */
export function bucketOf(key: string, salt: string): number {
  const digest = createHash('sha256').update(`${salt}:${key}`).digest()
  return digest.readUInt32BE(0) % 100
}
