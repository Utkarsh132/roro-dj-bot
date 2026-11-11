import 'server-only'
import { cookies, headers } from 'next/headers'
import { cache } from 'react'
import type { AccountStatus, StaffRole, User, UserRole } from '@/generated/prisma'
import { db, type DbClient } from './db'
import { hmac, pseudonymise, randomToken, safeEqual, sha256Base64Url } from './crypto'
import { getEnv } from './env'
import { AppError, forbidden, unauthenticated } from './errors'
import { announceSessionRevocation } from './session-revocation'

/**
 * Session authentication.
 *
 * A session is an opaque random token in an httpOnly cookie. Only its SHA-256
 * lives in the database, so a dump of the sessions table cannot be replayed as
 * live logins. Every request re-reads the session row, which means revocation
 * and suspension take effect immediately rather than at token expiry — the
 * cookie itself never carries identity or role claims.
 */

export const SESSION_COOKIE = 'roro_session'
export const CSRF_COOKIE = 'roro_csrf'
export const GUEST_CART_COOKIE = 'roro_cart'
export const CSRF_HEADER = 'x-roro-csrf'

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000 // 30 days
const SESSION_REFRESH_AFTER_MS = 24 * 60 * 60 * 1000

export interface SessionUser {
  id: string
  email: string
  emailVerifiedAt: Date | null
  handle: string
  handleDisplay: string
  displayName: string
  role: UserRole
  staffRole: StaffRole | null
  status: AccountStatus
}

export interface AuthContext {
  user: SessionUser
  sessionId: string
}

/** Uncached server-only lookup for the DJ bridge and active stream revocation.
 * Website IDs are authoritative; email and handles never establish ownership.
 */
export async function getWebsiteSession(userId: string, sessionId: string): Promise<{
  user: SessionUser; expiresAt: Date
} | null> {
  const session = await db.session.findUnique({ where: { id: sessionId }, include: { user: true } })
  if (!session || session.userId !== userId || session.revokedAt
    || session.expiresAt.getTime() <= Date.now() || session.user.deletedAt
    || session.user.status === 'SUSPENDED' || session.user.status === 'DEACTIVATED') return null
  return { user: toSessionUser(session.user), expiresAt: session.expiresAt }
}

function toSessionUser(user: User): SessionUser {
  return {
    id: user.id,
    email: user.email,
    emailVerifiedAt: user.emailVerifiedAt,
    handle: user.handle,
    handleDisplay: user.handleDisplay,
    displayName: user.displayName,
    role: user.role,
    staffRole: user.staffRole,
    status: user.status,
  }
}

function cookieOptions(maxAgeSeconds: number) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: getEnv().isProduction,
    path: '/',
    maxAge: maxAgeSeconds,
  }
}

/**
 * User agent and a pseudonymised client IP for the current request.
 *
 * Exported because consent records need exactly the same corroborating detail
 * as sessions do, and deriving it a second way would mean two different
 * pseudonyms for one visitor — which defeats the point of being able to
 * compare them when an acceptance is disputed.
 */
export async function requestFingerprint(): Promise<{ userAgent: string | null; ipHash: string | null }> {
  const headerList = await headers()
  const userAgent = headerList.get('user-agent')?.slice(0, 500) ?? null
  const forwarded = headerList.get('x-forwarded-for')?.split(',')[0]?.trim()
  const ip = forwarded || headerList.get('x-real-ip') || null
  return { userAgent, ipHash: ip ? pseudonymise('session-ip', ip) : null }
}

export interface IssuedSession {
  token: string
  sessionId: string
  csrfSecret: string
}

/** Create only the row, using the transaction that verified the credential.
 * The caller must commit before publishing cookies to the browser.
 */
export async function issueSession(userId: string, client: DbClient = db): Promise<IssuedSession> {
  const token = randomToken(32)
  const csrfSecret = randomToken(24)
  const { userAgent, ipHash } = await requestFingerprint()

  const session = await client.session.create({
    data: {
      userId,
      tokenHash: sha256Base64Url(token),
      csrfSecret,
      userAgent,
      ipHash,
      expiresAt: new Date(Date.now() + SESSION_TTL_MS),
    },
  })

  return { token, sessionId: session.id, csrfSecret }
}

export async function setSessionCookies(session: IssuedSession): Promise<void> {
  const jar = await cookies()
  jar.set(SESSION_COOKIE, session.token, cookieOptions(SESSION_TTL_MS / 1000))
  // The CSRF cookie is deliberately readable by client JS so the browser can
  // echo it back in a header. The double-submit check compares it against the
  // server-side secret bound to this session, so a value the attacker cannot
  // read is still required.
  jar.set(CSRF_COOKIE, csrfTokenFor(session.csrfSecret), {
    ...cookieOptions(SESSION_TTL_MS / 1000),
    httpOnly: false,
  })

}

/** Signup uses the hash of the account just created, not an unchecked user ID.
 * This covers a reset/deactivation occurring during post-signup email work.
 */
export async function createSession(userId: string, expectedPasswordHash: string, client: typeof db = db): Promise<{ token: string; sessionId: string }> {
  const now = new Date()
  const session = await client.$transaction(async tx => {
    const verified = await tx.user.updateMany({
      where: { id: userId, passwordHash: expectedPasswordHash, deletedAt: null,
        status: { notIn: ['SUSPENDED', 'DEACTIVATED'] } },
      data: { lastLoginAt: now, lastSeenAt: now },
    })
    if (verified.count !== 1) throw unauthenticated('Your account credentials changed. Please sign in again.')
    return issueSession(userId, tx)
  })
  await setSessionCookies(session)
  return { token: session.token, sessionId: session.sessionId }
}

export function csrfTokenFor(csrfSecret: string): string {
  return hmac('csrf', csrfSecret)
}

/**
 * Resolve the current session, or null. Cached per request, so a page that
 * calls it from several server components issues one query rather than many.
 */
export const getAuth = cache(async (): Promise<AuthContext | null> => {
  const jar = await cookies()
  const token = jar.get(SESSION_COOKIE)?.value
  if (!token) return null

  const session = await db.session.findUnique({
    where: { tokenHash: sha256Base64Url(token) },
    include: { user: true },
  })

  if (!session || session.revokedAt || session.expiresAt.getTime() <= Date.now()) return null
  if (session.user.deletedAt) return null
  if (session.user.status === 'SUSPENDED' || session.user.status === 'DEACTIVATED') return null

  // Sliding expiry, written at most once a day so reads stay cheap.
  if (Date.now() - session.lastUsedAt.getTime() > SESSION_REFRESH_AFTER_MS) {
    await db.session
      .updateMany({
        where: { id: session.id, revokedAt: null, expiresAt: { gt: new Date() } },
        data: { lastUsedAt: new Date(), expiresAt: new Date(Date.now() + SESSION_TTL_MS) },
      })
      .catch(() => undefined)
  }

  return { user: toSessionUser(session.user), sessionId: session.id }
})

export async function getCurrentUser(): Promise<SessionUser | null> {
  return (await getAuth())?.user ?? null
}

/** Require a signed-in user. Throws AppError otherwise. */
export async function requireUser(): Promise<SessionUser> {
  const auth = await getAuth()
  if (!auth) throw unauthenticated()
  return auth.user
}

/** Require a verified email address on top of authentication. */
export async function requireVerifiedUser(): Promise<SessionUser> {
  const user = await requireUser()
  if (!user.emailVerifiedAt) {
    throw new AppError('EMAIL_NOT_VERIFIED', 'Please verify your email address to continue.')
  }
  return user
}

/** True when the account can offer paid work (producer-side capabilities). */
export function canSell(user: SessionUser): boolean {
  return user.role === 'PRODUCER' || user.role === 'BOTH'
}

export function isStaff(user: SessionUser): boolean {
  return user.staffRole !== null
}

export function hasStaffRole(user: SessionUser, ...roles: StaffRole[]): boolean {
  // ADMIN is a superset of the other staff roles.
  if (user.staffRole === 'ADMIN') return true
  return user.staffRole !== null && roles.includes(user.staffRole)
}

export async function requireStaff(...roles: StaffRole[]): Promise<SessionUser> {
  const user = await requireUser()
  const allowed = roles.length > 0 ? hasStaffRole(user, ...roles) : isStaff(user)
  if (!allowed) throw forbidden('This area is restricted to Roro staff.')
  return user
}

export async function requireSeller(): Promise<SessionUser> {
  const user = await requireUser()
  if (!canSell(user)) {
    throw forbidden('Switch your account to a producer account to use this feature.')
  }
  return user
}

export async function destroySession(): Promise<void> {
  const jar = await cookies()
  const token = jar.get(SESSION_COOKIE)?.value
  if (token) {
    try {
      const tokenHash = sha256Base64Url(token)
      const session = await db.session.findUnique({ where: { tokenHash }, select: { id: true, userId: true } })
      await db.session.updateMany({ where: { tokenHash }, data: { revokedAt: new Date() } })
      if (session) announceSessionRevocation({ userId: session.userId, sessionId: session.id })
    } catch {
      // Clearing only the browser cookie would leave an in-flight copilot
      // request authorised by the still-live database session.
      throw new AppError('INTERNAL', 'Sign-out could not be confirmed. Please try again.')
    }
  }
  jar.delete(SESSION_COOKIE)
  jar.delete(CSRF_COOKIE)
}

export async function revokeAllSessions(userId: string, exceptSessionId?: string): Promise<void> {
  await db.session.updateMany({
    where: { userId, revokedAt: null, ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}) },
    data: { revokedAt: new Date() },
  })
  announceSessionRevocation({ userId, exceptSessionId })
}

/**
 * Double-submit CSRF check for state-changing requests.
 *
 * The token MUST arrive in the `x-roro-csrf` header. That is the entire
 * mechanism: a cross-site attacker's request carries the cookie automatically,
 * but the same-origin policy stops them reading it to set a header. An earlier
 * version fell back to the cookie when the header was missing, which made the
 * check compare the cookie against itself and pass for any forged request.
 *
 * Cookies are also SameSite=Lax, which blocks cross-site form POSTs on its own;
 * this is the second lock, and it only works if it is genuinely a second one.
 */
export async function assertCsrf(request?: Request): Promise<void> {
  const auth = await getAuth()
  if (!auth) return // No session means nothing to forge against.

  const session = await db.session.findUnique({
    where: { id: auth.sessionId },
    select: { csrfSecret: true },
  })
  if (!session) throw unauthenticated()

  const expected = csrfTokenFor(session.csrfSecret)
  const headerList = request ? request.headers : await headers()
  const provided = headerList.get(CSRF_HEADER) ?? ''

  if (!safeEqual(provided, expected)) {
    throw forbidden('Your session could not be verified. Please refresh and try again.')
  }
}

/** The CSRF token for the current session, for embedding in client forms. */
export async function currentCsrfToken(): Promise<string | null> {
  const auth = await getAuth()
  if (!auth) return null
  const session = await db.session.findUnique({
    where: { id: auth.sessionId },
    select: { csrfSecret: true },
  })
  return session ? csrfTokenFor(session.csrfSecret) : null
}

/**
 * Stable, non-identifying key for a visitor. Used for play deduplication and
 * profile-view counting without storing raw IP addresses.
 */
export async function visitorKey(): Promise<string> {
  const auth = await getAuth()
  if (auth) return `u:${auth.user.id}`

  const headerList = await headers()
  const forwarded = headerList.get('x-forwarded-for')?.split(',')[0]?.trim()
  const ip = forwarded || headerList.get('x-real-ip') || 'unknown'
  const ua = headerList.get('user-agent') ?? 'unknown'
  return `a:${pseudonymise('visitor', `${ip}|${ua}`)}`
}
