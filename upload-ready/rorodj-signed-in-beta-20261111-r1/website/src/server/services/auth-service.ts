import 'server-only'
import type { Availability, GemaStatus, PrismaClient, ProviderType, User, UserRole } from '@/generated/prisma'
import { issueSession, setSessionCookies, destroySession, type SessionUser } from '@/lib/auth'
import { hashPassword, numericCode, randomToken, safeEqual, sha256Base64Url, verifyPassword } from '@/lib/crypto'
import { db, type DbClient } from '@/lib/db'
import { AppError, badRequest, conflict, forbidden, unauthenticated, validationFailed } from '@/lib/errors'
import { normaliseIpi } from '@/lib/gema'
import { REGISTRATION_CONSENT } from '@/lib/legal'
import { sanitiseRoleKeys } from '@/lib/music-roles'
import { normalizeEmail, validateHandle } from '@/lib/handles'
import { enforceRateLimit } from '@/lib/rate-limit'
import { syncBadges } from '@/lib/badges'
import { announceSessionRevocation } from '@/lib/session-revocation'
import { afterCommit, beginCommitHooks, discardCommitHooks, takeCommitHooks } from '@/lib/transaction-hooks'
import { indexEntity } from './search-service'
import { sendTemplatedEmail } from './email-service'

/**
 * Credentials, email tokens and sessions.
 *
 * Three rules shape everything in this file:
 *
 *  1. **Nothing here confirms whether an address or a handle belongs to
 *     somebody.** Sign-in, password reset and resend all answer identically
 *     for a known and an unknown account, and sign-in spends the same scrypt
 *     work either way so the timing does not answer the question the message
 *     refuses to.
 *  2. **Only hashes are stored.** Passwords are scrypt, email links are a
 *     random token whose SHA-256 is what lands in `EmailToken.tokenHash`; the
 *     plaintext exists only in the message that was sent.
 *  3. **A password change is a session event.** Reset and change both revoke
 *     every other session, because "I think someone is in my account" has to
 *     have an answer the user can execute themselves.
 */

// A verification link is a convenience, so it can live a day. A reset link is a
// live credential for the account, so it expires in minutes.
export const VERIFY_TOKEN_TTL_HOURS = 24
export const RESET_TOKEN_TTL_MINUTES = 60

/**
 * Run `fn` inside a transaction, or join the caller's if one is already open.
 *
 * `src/lib` is lead-owned, so the identity cluster shares this one
 * implementation rather than five copies of the same three lines.
 */
export async function withTransaction<T>(
  client: DbClient,
  fn: (tx: DbClient) => Promise<T>,
): Promise<T> {
  if ('$transaction' in client && typeof client.$transaction === 'function') {
    let hooks: Array<() => void> = []
    const result = await (client as PrismaClient).$transaction(async tx => {
      beginCommitHooks(tx)
      try {
        const value = await fn(tx)
        hooks = takeCommitHooks(tx)
        return value
      } catch (error) {
        discardCommitHooks(tx)
        throw error
      }
    })
    for (const hook of hooks) hook()
    return result
  }
  return fn(client)
}

/**
 * Revoke sessions with the caller's client, so a revocation commits or rolls
 * back together with the change that demanded it. `revokeAllSessions` in
 * `@/lib/auth` always targets the root client, which cannot compose with a
 * transaction that may still fail.
 */
export async function revokeSessions(
  userId: string,
  options: { exceptSessionId?: string } = {},
  client: DbClient = db,
): Promise<number> {
  const result = await client.session.updateMany({
    where: {
      userId,
      revokedAt: null,
      ...(options.exceptSessionId ? { id: { not: options.exceptSessionId } } : {}),
    },
    data: { revokedAt: new Date() },
  })
  afterCommit(client, () => announceSessionRevocation({ userId, exceptSessionId: options.exceptSessionId }))
  return result.count
}

export function toSessionUser(user: User): SessionUser {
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

// ---------------------------------------------------------------------------
// Handle availability (the anti-impersonation control)
// ---------------------------------------------------------------------------

/**
 * How long a released handle stays unavailable to anyone but its previous
 * owner. Reusing a handle the day after it was dropped lets a stranger inherit
 * an audience that was addressing someone else.
 */
export const HANDLE_RELEASE_COOLDOWN_DAYS = 30

export type HandleRejection = 'INVALID' | 'RESERVED' | 'TAKEN' | 'CONFUSABLE' | 'RECENTLY_RELEASED'

export interface HandleAvailability {
  ok: boolean
  rejection?: HandleRejection
  message?: string
  normalized: string
  display: string
  confusable: string
}

/**
 * Decide whether `input` may be claimed by `forUserId` (null at signup).
 *
 * The confusable check is the part that matters: `handle` is uniquely indexed,
 * so exact duplicates are impossible anyway, but `n0vas0und` and `novasound`
 * are different strings that are the same name to a reader. A collision on
 * `handleConfusable` is therefore refused even though the database would have
 * accepted the row.
 */
export async function checkHandleAvailability(
  input: string,
  forUserId: string | null = null,
  client: DbClient = db,
  now: Date = new Date(),
): Promise<HandleAvailability> {
  const validation = validateHandle(input)
  const base = {
    normalized: validation.normalized,
    display: validation.display,
    confusable: validation.confusable,
  }

  if (!validation.ok) {
    return {
      ok: false,
      rejection: validation.problem === 'RESERVED' ? 'RESERVED' : 'INVALID',
      message: validation.message ?? 'That handle cannot be used.',
      ...base,
    }
  }

  const reserved = await client.reservedHandle.findUnique({
    where: { handle: validation.normalized },
    select: { handle: true },
  })
  if (reserved) {
    return { ok: false, rejection: 'RESERVED', message: 'That handle is reserved.', ...base }
  }

  const clash = await client.user.findFirst({
    where: {
      ...(forUserId ? { id: { not: forUserId } } : {}),
      OR: [{ handle: validation.normalized }, { handleConfusable: validation.confusable }],
    },
    select: { id: true, handle: true },
  })
  if (clash) {
    // Both cases get the same message. Telling someone their handle was refused
    // as "too similar to an existing account" is a hint about which account.
    return {
      ok: false,
      rejection: clash.handle === validation.normalized ? 'TAKEN' : 'CONFUSABLE',
      message: 'That handle is not available.',
      ...base,
    }
  }

  const cooldownStart = new Date(now.getTime() - HANDLE_RELEASE_COOLDOWN_DAYS * 24 * 60 * 60 * 1000)
  const released = await client.handleHistory.findFirst({
    where: {
      oldHandle: validation.normalized,
      releasedAt: { gt: cooldownStart },
      ...(forUserId ? { userId: { not: forUserId } } : {}),
    },
    select: { id: true },
  })
  if (released) {
    return { ok: false, rejection: 'RECENTLY_RELEASED', message: 'That handle is not available.', ...base }
  }

  return { ok: true, ...base }
}

function handleError(availability: HandleAvailability): AppError {
  const message = availability.message ?? 'That handle is not available.'
  return availability.rejection === 'INVALID'
    ? validationFailed({ handle: [message] }, message)
    : conflict(message)
}

// ---------------------------------------------------------------------------
// Email tokens
// ---------------------------------------------------------------------------

interface IssuedToken {
  token: string
  /** Six-digit code carried in the same email as the link. */
  code: string
  expiresAt: Date
}

/**
 * Wrong codes tolerated per token before it is burned.
 *
 * Six digits is a million possibilities — trivial for a script and slow for a
 * person. Five attempts keeps a mistyped code forgiving while making guessing
 * useless: an attacker must obtain a fresh token to keep trying, and that
 * requires the mailbox they are trying to break into.
 */
export const MAX_CODE_ATTEMPTS = 5

async function issueEmailToken(
  userId: string,
  purpose: 'VERIFY_EMAIL' | 'PASSWORD_RESET' | 'EMAIL_CHANGE',
  ttlMs: number,
  client: DbClient,
  newEmail?: string,
): Promise<IssuedToken> {
  // A new link invalidates the previous one: two live reset links double the
  // window an intercepted mailbox is useful for.
  await client.emailToken.updateMany({
    where: { userId, purpose, consumedAt: null },
    data: { consumedAt: new Date() },
  })

  const token = randomToken(32)
  // Both are issued together and are interchangeable: the link is convenient on
  // a desktop, the code is far easier on a phone where the mail app and the
  // browser are different contexts. Only their hashes are stored.
  const code = numericCode(6)
  const expiresAt = new Date(Date.now() + ttlMs)
  await client.emailToken.create({
    data: {
      userId,
      purpose,
      tokenHash: sha256Base64Url(token),
      codeHash: sha256Base64Url(code),
      newEmail: newEmail ?? null,
      expiresAt,
    },
  })
  return { token, code, expiresAt }
}

/**
 * Redeem a six-digit code for `purpose`, returning the token it stands for.
 *
 * Deliberately answers identically whether the address is unknown, the code is
 * wrong, or the token has expired — the endpoint must not become a way to
 * discover which addresses have accounts. The attempt counter is incremented
 * before the comparison, so a crash or a disconnect mid-request cannot be used
 * to get a free guess.
 */
async function redeemCode(
  email: string,
  purpose: 'VERIFY_EMAIL' | 'PASSWORD_RESET' | 'EMAIL_CHANGE',
  code: string,
  client: DbClient,
): Promise<string> {
  const normalized = normalizeEmail(email)
  const user = await client.user.findUnique({
    where: { emailNormalized: normalized },
    select: { id: true },
  })
  if (!user) throw badRequest(INVALID_CODE_MESSAGE)

  const row = await client.emailToken.findFirst({
    where: { userId: user.id, purpose, consumedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: 'desc' },
    select: { id: true, codeHash: true, attempts: true },
  })
  if (!row || !row.codeHash) throw badRequest(INVALID_CODE_MESSAGE)

  if (row.attempts >= MAX_CODE_ATTEMPTS) {
    // Burn it rather than leaving a hot token with a spent counter around.
    await client.emailToken.updateMany({
      where: { id: row.id, consumedAt: null },
      data: { consumedAt: new Date() },
    })
    throw badRequest(INVALID_CODE_MESSAGE)
  }

  // Reserve one of the bounded guesses atomically. A stale read of attempts
  // must not give every simultaneous request another attempt.
  const reserved = await client.emailToken.updateMany({
    where: { id: row.id, consumedAt: null, expiresAt: { gt: new Date() }, attempts: { lt: MAX_CODE_ATTEMPTS } },
    data: { attempts: { increment: 1 } },
  })
  if (reserved.count !== 1) throw badRequest(INVALID_CODE_MESSAGE)

  if (!safeEqual(sha256Base64Url(code.trim()), row.codeHash)) {
    throw badRequest(INVALID_CODE_MESSAGE)
  }

  return row.id
}

const INVALID_TOKEN_MESSAGE = 'This link is invalid, has expired, or has already been used.'

/**
 * Consume a token row that has already been identified by code.
 *
 * Single use is enforced by the update predicate rather than by a prior read,
 * for the same reason the link path does it: two simultaneous submissions of
 * the same code must not both succeed.
 */
async function claimTokenById(
  id: string,
  client: DbClient,
): Promise<{ userId: string; newEmail: string | null }> {
  const claimed = await client.emailToken.updateMany({
    where: { id, consumedAt: null, expiresAt: { gt: new Date() } },
    data: { consumedAt: new Date() },
  })
  if (claimed.count === 0) throw badRequest(INVALID_CODE_MESSAGE)

  const row = await client.emailToken.findUnique({
    where: { id },
    select: { userId: true, newEmail: true },
  })
  if (!row) throw badRequest(INVALID_CODE_MESSAGE)
  return row
}
const INVALID_CODE_MESSAGE = 'That code is invalid, has expired, or has already been used.'

async function consumeEmailToken(
  token: string,
  purpose: 'VERIFY_EMAIL' | 'PASSWORD_RESET' | 'EMAIL_CHANGE',
  client: DbClient,
): Promise<{ id: string; userId: string; newEmail: string | null }> {
  const row = await client.emailToken.findUnique({
    where: { tokenHash: sha256Base64Url(token) },
    select: { id: true, userId: true, purpose: true, newEmail: true, consumedAt: true, expiresAt: true },
  })
  if (!row || row.purpose !== purpose || row.consumedAt || row.expiresAt.getTime() <= Date.now()) {
    throw badRequest(INVALID_TOKEN_MESSAGE)
  }

  // Single use is enforced by the update predicate, not by the read above: two
  // simultaneous submissions of the same link must not both succeed.
  const claimed = await client.emailToken.updateMany({
    where: { id: row.id, consumedAt: null, expiresAt: { gt: new Date() } },
    data: { consumedAt: new Date() },
  })
  if (claimed.count === 0) throw badRequest(INVALID_TOKEN_MESSAGE)

  return { id: row.id, userId: row.userId, newEmail: row.newEmail }
}

// ---------------------------------------------------------------------------
// Sign up
// ---------------------------------------------------------------------------

export interface SignUpInput {
  email: string
  password: string
  handle: string
  displayName: string
  role?: UserRole
  /**
   * Everything the enrolment form collects. Optional as a group: the wizard
   * gathers it, but the API stays usable without it, and a field left blank is
   * simply not written rather than stored as an empty string.
   */
  profile?: SignUpProfileInput
  /**
   * Corroborating detail for the consent record, supplied by the route.
   *
   * Passed in rather than read from request context inside the service, so the
   * service stays callable from tests and scripts that have no request.
   */
  consentContext?: { ipHash: string | null; userAgent: string | null }
}

export interface SignUpProfileInput {
  tagline?: string
  bio?: string
  city?: string
  country?: string
  timezone?: string
  languages?: string[]
  genres?: string[]
  instruments?: string[]
  skills?: string[]
  availability?: Availability
  availabilityNote?: string
  responseTimeHours?: number
  providerType?: ProviderType
  musicRoles?: string[]
  gemaStatus?: GemaStatus
  gemaIpiNumber?: string
  /** Free-form answers to the role-specific questions, keyed by question id. */
  answers?: { key: string; value: string }[]
}

export interface SignUpResult {
  user: User
  /** False when the address was already registered — the caller sees no difference. */
  created: boolean
}

/**
 * Create an account.
 *
 * The user, their profile and their notification preferences are written in one
 * transaction: an account that exists without a profile row is a broken account,
 * and a half-created one would block the handle it took.
 */
export async function signUp(input: SignUpInput, client: DbClient = db): Promise<User> {
  const email = normalizeEmail(input.email)
  await enforceRateLimit('auth:signup', email)

  const displayName = input.displayName.trim()
  if (displayName.length < 2 || displayName.length > 80) {
    throw validationFailed({ displayName: ['Use between 2 and 80 characters.'] })
  }
  if (input.password.length < 10) {
    throw validationFailed({ password: ['Use at least 10 characters.'] })
  }

  const availability = await checkHandleAvailability(input.handle, null, client)
  if (!availability.ok) throw handleError(availability)

  const existing = await client.user.findUnique({ where: { emailNormalized: email }, select: { id: true } })
  if (existing) {
    // Registration is a public endpoint, so this is the one place where the
    // answer has to be given: the alternative is silently doing nothing and
    // leaving the real owner with an account they cannot use.
    throw conflict('An account already exists for that email address.')
  }

  const passwordHash = await hashPassword(input.password)
  const { ipHash, userAgent } = input.consentContext ?? { ipHash: null, userAgent: null }

  const user = await withTransaction(client, async (tx) => {
    const created = await tx.user.create({
      data: {
        email: input.email.trim(),
        emailNormalized: email,
        passwordHash,
        handle: availability.normalized,
        handleDisplay: availability.display,
        handleConfusable: availability.confusable,
        displayName,
        role: input.role ?? 'ARTIST',
        // Accounts start usable. Verification still happens -- the mail is
        // still sent and the badge still flips -- but it gates nothing, so
        // nobody is locked out of the product waiting for an email. signIn has
        // never blocked PENDING_VERIFICATION either; leaving accounts in that
        // state only made the signup screen tell people to go and check their
        // inbox before they could continue, which was not true.
        status: 'ACTIVE',
        profile: { create: profileData(input.profile) },
        notificationPrefs: {
          create: (['SOCIAL', 'MESSAGES', 'PROJECTS', 'PAYMENTS', 'RIGHTS', 'PLATFORM', 'SUPPORT'] as const).map(
            (group) => ({ group }),
          ),
        },
        // Written in the same transaction as the user, not after it. A failure
        // here must roll the account back: a signup that half-succeeded still
        // consumed the handle, so the person is told the name is taken by an
        // account that, from their side, was never created.
        ...(input.profile?.answers?.length
          ? {
              enrolmentAnswers: {
                create: input.profile.answers.map((answer) => ({
                  key: answer.key,
                  value: answer.value,
                })),
              },
            }
          : {}),
        // Proof of consent, written in the same transaction as the account.
        //
        // Art. 7 Abs. 1 DSGVO puts the burden of proof on us: "the controller
        // shall be able to demonstrate that the data subject has consented".
        // A tick that is validated and then thrown away demonstrates nothing,
        // so the accepted *version* of each document is stored — the question
        // in a dispute is never whether a box was ticked, it is which wording
        // it was ticked against.
        //
        // Two rows rather than one: AGB and Datenschutzerklärung version
        // independently, and a later change to one must not be able to imply
        // fresh consent to the other.
        legalConsents: {
          create: [
            { document: 'TERMS', version: REGISTRATION_CONSENT.terms, ipHash, userAgent },
            { document: 'PRIVACY', version: REGISTRATION_CONSENT.privacy, ipHash, userAgent },
          ],
        },
      },
    })
    return created
  })

  const { token, code, expiresAt } = await issueEmailToken(
    user.id,
    'VERIFY_EMAIL',
    VERIFY_TOKEN_TTL_HOURS * 60 * 60 * 1000,
    client,
  )
  await sendTemplatedEmail(
    { userId: user.id, email: user.email },
    'verifyEmail',
    {
      displayName: user.displayName,
      verifyUrl: `/verify-email?token=${encodeURIComponent(token)}`,
      code,
      expiresInHours: Math.max(1, Math.round((expiresAt.getTime() - Date.now()) / 3_600_000)),
    },
    client,
  )

  return user
}

/**
 * Only write fields that were actually given.
 *
 * An untouched wizard field arrives as undefined and must stay unset: writing
 * '' would turn "not answered" into "answered with nothing", which reads as a
 * deliberately blank tagline on the public profile and cannot be told apart
 * from the real thing later.
 */
function profileData(profile: SignUpProfileInput | undefined) {
  if (!profile) return {}
  const trimmed = (value: string | undefined) => {
    const next = value?.trim()
    return next ? next : undefined
  }
  const list = (values: string[] | undefined) => {
    const next = values?.map((value) => value.trim()).filter(Boolean)
    return next && next.length > 0 ? next : undefined
  }

  return {
    ...(trimmed(profile.tagline) ? { tagline: trimmed(profile.tagline) } : {}),
    ...(trimmed(profile.bio) ? { bio: trimmed(profile.bio) } : {}),
    ...(trimmed(profile.city) ? { city: trimmed(profile.city) } : {}),
    ...(trimmed(profile.country) ? { country: trimmed(profile.country) } : {}),
    ...(trimmed(profile.timezone) ? { timezone: trimmed(profile.timezone) } : {}),
    ...(list(profile.languages) ? { languages: list(profile.languages) } : {}),
    ...(list(profile.genres) ? { genres: list(profile.genres) } : {}),
    ...(list(profile.instruments) ? { instruments: list(profile.instruments) } : {}),
    ...(list(profile.skills) ? { skills: list(profile.skills) } : {}),
    ...(profile.availability ? { availability: profile.availability } : {}),
    ...(trimmed(profile.availabilityNote) ? { availabilityNote: trimmed(profile.availabilityNote) } : {}),
    ...(typeof profile.responseTimeHours === 'number'
      ? { responseTimeHours: profile.responseTimeHours }
      : {}),
    ...(profile.providerType ? { providerType: profile.providerType } : {}),
    // Sanitised against the taxonomy: anything outside it is dropped rather
    // than stored, so a client cannot put arbitrary strings into a field that
    // is rendered on profiles and searched against.
    ...(sanitiseRoleKeys(profile.musicRoles).length > 0
      ? { musicRoles: sanitiseRoleKeys(profile.musicRoles) }
      : {}),
    ...(profile.gemaStatus ? { gemaStatus: profile.gemaStatus } : {}),
    // Only stored if it is actually a valid IPI. A half-typed number is worse
    // than none: it looks like a verified identifier and is not one.
    ...(normaliseIpi(profile.gemaIpiNumber)
      ? { gemaIpiNumber: normaliseIpi(profile.gemaIpiNumber) as string, gemaConfirmedAt: new Date() }
      : {}),
  }
}

// ---------------------------------------------------------------------------
// Sign in
// ---------------------------------------------------------------------------

export interface SignInInput {
  email: string
  password: string
  /** Extra rate-limit bucket, normally a pseudonymised IP from the route. */
  clientKey?: string
}

export interface SignInResult {
  user: SessionUser
  sessionId: string
}

/**
 * A wrong password and an unknown address are the same event as far as anything
 * observable is concerned.
 */
const GENERIC_SIGNIN_FAILURE = 'That email address and password do not match an account.'

let dummyHashPromise: Promise<string> | null = null
function dummyPasswordHash(): Promise<string> {
  // Hashed once per process from a value nobody knows, so the comparison it
  // feeds can never succeed and its cost is the real cost.
  dummyHashPromise ??= hashPassword(randomToken(24))
  return dummyHashPromise
}

export async function signIn(input: SignInInput, client: DbClient = db): Promise<SignInResult> {
  const email = normalizeEmail(input.email)
  await enforceRateLimit('auth:login', email)
  if (input.clientKey) await enforceRateLimit('auth:login', input.clientKey)

  const user = await client.user.findUnique({ where: { emailNormalized: email } })

  // The verification always runs. Returning early for an unknown address would
  // make "no such account" measurably faster than "wrong password", which is
  // the account-existence oracle this whole shape exists to avoid.
  const passwordOk = user
    ? await verifyPassword(input.password, user.passwordHash)
    : await verifyPassword(input.password, await dummyPasswordHash())

  if (!user || !passwordOk || user.deletedAt) {
    throw new AppError('UNAUTHENTICATED', GENERIC_SIGNIN_FAILURE)
  }

  // Status is checked only after the password verified, so it cannot be probed
  // without the credential.
  if (user.status === 'SUSPENDED') {
    throw new AppError(
      'ACCOUNT_RESTRICTED',
      user.statusReason
        ? `This account is suspended: ${user.statusReason}`
        : 'This account is suspended. Contact support if you think that is wrong.',
    )
  }
  if (user.status === 'DEACTIVATED') {
    throw new AppError(
      'ACCOUNT_RESTRICTED',
      'This account has been deactivated. Contact support to restore it.',
    )
  }

  const now = new Date()
  const session = await withTransaction(client, async tx => {
    // This conditional UPDATE locks the user row through session creation.
    // A reset either wins first (the hash no longer matches), or waits and
    // revokes this session in its own transaction. Old credentials cannot
    // create a valid session after a committed reset.
    const current = await tx.user.updateMany({
      where: { id: user.id, passwordHash: user.passwordHash, deletedAt: null,
        status: { notIn: ['SUSPENDED', 'DEACTIVATED'] } },
      data: { lastLoginAt: now, lastSeenAt: now },
    })
    if (current.count !== 1) throw new AppError('UNAUTHENTICATED', GENERIC_SIGNIN_FAILURE)
    return issueSession(user.id, tx)
  })
  await setSessionCookies(session)
  return { user: toSessionUser({ ...user, lastLoginAt: now }), sessionId: session.sessionId }
}

export async function signOut(): Promise<void> {
  await destroySession()
}

// ---------------------------------------------------------------------------
// Password reset
// ---------------------------------------------------------------------------

export interface RequestPasswordResetResult {
  /** Always true. The caller has no way to learn whether mail was sent. */
  accepted: true
}

/**
 * Start a password reset. Succeeds identically for an address with no account:
 * the response to this endpoint must not be a way to enumerate users.
 */
export async function requestPasswordReset(
  emailInput: string,
  client: DbClient = db,
): Promise<RequestPasswordResetResult> {
  const email = normalizeEmail(emailInput)
  await enforceRateLimit('auth:password-reset', email)

  const user = await client.user.findUnique({
    where: { emailNormalized: email },
    select: { id: true, email: true, displayName: true, deletedAt: true, status: true },
  })

  if (user && !user.deletedAt && user.status !== 'DEACTIVATED') {
    const { token, code } = await issueEmailToken(
      user.id,
      'PASSWORD_RESET',
      RESET_TOKEN_TTL_MINUTES * 60 * 1000,
      client,
    )
    await sendTemplatedEmail(
      { userId: user.id, email: user.email },
      'passwordReset',
      {
        displayName: user.displayName,
        resetUrl: `/reset-password?token=${encodeURIComponent(token)}`,
        code,
        expiresInMinutes: RESET_TOKEN_TTL_MINUTES,
      },
      client,
    )
  }

  return { accepted: true }
}

export interface ResetPasswordInput {
  token: string
  newPassword: string
}

/** Consume a reset link, set the new password and end every existing session. */
export async function resetPassword(input: ResetPasswordInput, client: DbClient = db): Promise<void> {
  if (input.newPassword.length < 10) {
    throw validationFailed({ newPassword: ['Use at least 10 characters.'] })
  }

  // Hash work stays outside the write transaction. A failed hash, password
  // update or session revocation must leave the link usable.
  const passwordHash = await hashPassword(input.newPassword)
  await withTransaction(client, async tx => {
    const claimed = await consumeEmailToken(input.token, 'PASSWORD_RESET', tx)
    await applyPasswordReset(claimed.userId, passwordHash, tx)
  })
}

/** Reset by six-digit code instead of by link. */
export async function resetPasswordByCode(
  emailInput: string,
  code: string,
  newPassword: string,
  client: DbClient = db,
): Promise<void> {
  if (newPassword.length < 10) {
    throw validationFailed({ newPassword: ['Use at least 10 characters.'] })
  }
  const tokenId = await redeemCode(emailInput, 'PASSWORD_RESET', code, client)
  const passwordHash = await hashPassword(newPassword)
  // Code attempts remain durable so a wrong guess is never rolled back. The
  // successful single-use claim and its account transition commit together.
  await withTransaction(client, async tx => {
    const claimed = await claimTokenById(tokenId, tx)
    await applyPasswordReset(claimed.userId, passwordHash, tx)
  })
}

async function applyPasswordReset(
  userId: string,
  passwordHash: string,
  client: DbClient,
): Promise<void> {
  await client.user.update({ where: { id: userId }, data: { passwordHash } })
  // This helper receives the transaction that also owns the token claim.
  await revokeSessions(userId, {}, client)
}

// ---------------------------------------------------------------------------
// Email verification
// ---------------------------------------------------------------------------

export async function verifyEmail(token: string, client: DbClient = db): Promise<User> {
  return withTransaction(client, async tx => {
    const claimed = await consumeEmailToken(token, 'VERIFY_EMAIL', tx)
    return applyVerification(claimed.userId, tx)
  })
}

/**
 * Verify by six-digit code instead of by link.
 *
 * Same effect, same single-use guarantee — only the way the token was located
 * differs. Rate limiting lives in the route, keyed by visitor, so guessing is
 * bounded from both ends: attempts per token here, requests per client there.
 */
export async function verifyEmailByCode(
  emailInput: string,
  code: string,
  client: DbClient = db,
): Promise<User> {
  const tokenId = await redeemCode(emailInput, 'VERIFY_EMAIL', code, client)
  return withTransaction(client, async tx => {
    const claimed = await claimTokenById(tokenId, tx)
    return applyVerification(claimed.userId, tx)
  })
}

async function applyVerification(userId: string, client: DbClient): Promise<User> {
  const user = await withTransaction(client, async (tx) => {
    await tx.user.updateMany({
      where: { id: userId, deletedAt: null, emailVerifiedAt: null },
      data: { emailVerifiedAt: new Date() },
    })
    // The predicate, not a previous status read, decides whether verification
    // may lift pending state. Concurrent suspension/deactivation wins safely.
    await tx.user.updateMany({ where: { id: userId, deletedAt: null, status: 'PENDING_VERIFICATION' }, data: { status: 'ACTIVE' } })
    const current = await tx.user.findUnique({ where: { id: userId } })
    if (!current || current.deletedAt) throw badRequest(INVALID_TOKEN_MESSAGE)
    return current
  })

  await indexEntity('PERSON', user.id, client)
  await syncBadges(user.id, client)
  await sendTemplatedEmail(
    { userId: user.id, email: user.email },
    'welcome',
    { displayName: user.displayName, handle: user.handleDisplay },
    client,
  )

  return user
}

/** Re-send a verification link. Reveals nothing about whether the address exists. */
export async function resendVerification(
  emailInput: string,
  client: DbClient = db,
): Promise<{ accepted: true }> {
  const email = normalizeEmail(emailInput)
  await enforceRateLimit('auth:verify-email', email)

  const user = await client.user.findUnique({
    where: { emailNormalized: email },
    select: { id: true, email: true, displayName: true, emailVerifiedAt: true, deletedAt: true },
  })

  if (user && !user.deletedAt && !user.emailVerifiedAt) {
    const { token, code } = await issueEmailToken(
      user.id,
      'VERIFY_EMAIL',
      VERIFY_TOKEN_TTL_HOURS * 60 * 60 * 1000,
      client,
    )
    await sendTemplatedEmail(
      { userId: user.id, email: user.email },
      'verifyEmail',
      {
        displayName: user.displayName,
        verifyUrl: `/verify-email?token=${encodeURIComponent(token)}`,
        code,
        expiresInHours: VERIFY_TOKEN_TTL_HOURS,
      },
      client,
    )
  }

  return { accepted: true }
}

// ---------------------------------------------------------------------------
// Password change
// ---------------------------------------------------------------------------

export interface ChangePasswordInput {
  currentPassword: string
  newPassword: string
  /** The session doing the change, which is the one session kept alive. */
  keepSessionId?: string
}

export async function changePassword(
  actor: SessionUser,
  input: ChangePasswordInput,
  client: DbClient = db,
): Promise<{ revokedSessions: number }> {
  if (input.newPassword.length < 10) {
    throw validationFailed({ newPassword: ['Use at least 10 characters.'] })
  }
  if (input.newPassword === input.currentPassword) {
    throw validationFailed({ newPassword: ['Choose a password you have not used here before.'] })
  }

  const user = await client.user.findUnique({
    where: { id: actor.id },
    select: { id: true, passwordHash: true },
  })
  if (!user) throw unauthenticated()

  if (!(await verifyPassword(input.currentPassword, user.passwordHash))) {
    throw forbidden('Your current password is not correct.')
  }

  const passwordHash = await hashPassword(input.newPassword)

  return withTransaction(client, async (tx) => {
    const changed = await tx.user.updateMany({
      where: { id: actor.id, passwordHash: user.passwordHash, deletedAt: null,
        status: { notIn: ['SUSPENDED', 'DEACTIVATED'] } },
      data: { passwordHash },
    })
    if (changed.count !== 1) throw forbidden('Your account credentials changed. Sign in again before changing your password.')
    if (input.keepSessionId) {
      const current = await tx.session.findFirst({
        where: { id: input.keepSessionId, userId: actor.id, revokedAt: null, expiresAt: { gt: new Date() } },
        select: { id: true },
      })
      if (!current) throw unauthenticated()
    }
    const revokedSessions = await revokeSessions(
      actor.id,
      { exceptSessionId: input.keepSessionId },
      tx,
    )
    return { revokedSessions }
  })
}
