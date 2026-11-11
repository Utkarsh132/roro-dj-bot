import { created, mutation, readJson, withRateLimit } from '@/lib/api'
import { createSession, requestFingerprint } from '@/lib/auth'
import { rateLimitVisitorKey } from '@/lib/rate-limit-identity'
import {
  emailSchema,
  handleSchema,
  passwordSchema,
  strictObject,
  text,
  z,
} from '@/lib/validation'
import { signUp } from '@/server/services/auth-service'

/**
 * `role` is the marketplace side a person signs up for, and is the only
 * privilege-shaped field accepted here. `staffRole`, `status` and
 * `emailVerifiedAt` live in the same table and are absent from this schema, so
 * `strictObject` rejects a request that tries to set them. The nested profile
 * object is strict for the same reason — it must never become a way to reach a
 * Profile column that is not listed here.
 */
const shortList = (max: number, itemMax = 40) =>
  z.array(text(itemMax, 1)).max(max).optional()

const profileSchema = strictObject({
  tagline: text(140).optional(),
  bio: text(2000).optional(),
  city: text(80).optional(),
  country: text(2, 2).optional(),
  timezone: text(60).optional(),
  languages: shortList(10),
  genres: shortList(12),
  instruments: shortList(15),
  skills: shortList(15),
  availability: z.enum(['AVAILABLE', 'LIMITED', 'UNAVAILABLE', 'VACATION', 'CUSTOM']).optional(),
  availabilityNote: text(200).optional(),
  // Capped at a year: the field is a response-time promise shown to buyers, and
  // an unbounded integer here would render as nonsense on a profile.
  responseTimeHours: z.number().int().min(1).max(8760).optional(),
  providerType: z.enum(['NONE', 'PRIVATE', 'PROFESSIONAL']).optional(),
  // Validated against the taxonomy in the service, not here — the closed set
  // lives in one place and this schema only bounds the size.
  musicRoles: z.array(text(40, 1)).max(12).optional(),
  gemaStatus: z.enum(['NONE', 'MEMBER', 'PENDING', 'UNDISCLOSED']).optional(),
  // Loose here on purpose: the shape is enforced in the service via
  // normaliseIpi, which strips the punctuation societies print it with.
  gemaIpiNumber: text(24).optional(),
  answers: z
    .array(strictObject({ key: text(60, 1), value: text(1000, 1) }))
    .max(30)
    .optional(),
}).optional()

const bodySchema = strictObject({
  email: emailSchema,
  password: passwordSchema,
  handle: handleSchema,
  displayName: text(80, 2),
  role: z.enum(['ARTIST', 'PRODUCER', 'BOTH']).optional(),
  profile: profileSchema,
  /**
   * Acceptance of the AGB and the Datenschutzerklärung.
   *
   * `z.literal(true)` rather than a boolean: the request is rejected unless the
   * value is exactly `true`, so a client that omits the field, sends `false`,
   * or sends a truthy string cannot register an account. Consent has to be an
   * active choice — a pre-ticked or inferred box is not consent under Art. 4
   * Nr. 11 DSGVO, and the server is the only place that can actually enforce
   * that, since the checkbox in the browser is advisory.
   */
  acceptedTerms: z.literal(true),
})

export const POST = mutation(async (request) => {
  // The service rate-limits per email address; this bucket stops one client
  // from walking through a list of addresses.
  await withRateLimit('auth:signup', await rateLimitVisitorKey())

  const input = await readJson(request, bodySchema)

  // Derived server-side, never accepted from the client: a self-reported IP or
  // user agent on a consent record is worth nothing as evidence.
  const consentContext = await requestFingerprint()
  const user = await signUp({ ...input, consentContext })

  // Sign the new account in immediately.
  //
  // The enrolment form ends with a profile photo, and uploading one requires a
  // session — the account has to exist and be usable before its owner can
  // finish describing themselves. Verification mail is still sent and still
  // flips the badge, but it gates nothing: sign-in has never rejected an
  // unverified account, so the old "check your email before you can continue"
  // message was telling people about a barrier that did not exist.
  await createSession(user.id, user.passwordHash)

  return created({
    user: {
      id: user.id,
      handle: user.handleDisplay,
      displayName: user.displayName,
      role: user.role,
    },
    emailVerified: user.emailVerifiedAt !== null,
  })
})
