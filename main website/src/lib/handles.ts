/**
 * Public handles (@novasound → /u/novasound).
 *
 * Handles are normalised aggressively before storage so that visually similar
 * strings cannot be used to impersonate an existing account. The normalised
 * form is what gets stored in `User.handle` and uniquely indexed; the string the
 * user typed is kept separately in `handleDisplay` for presentation.
 */

export const HANDLE_MIN_LENGTH = 3
export const HANDLE_MAX_LENGTH = 30

/** Words that must never become a handle: routes, roles and support surfaces. */
export const RESERVED_HANDLES: readonly string[] = [
  // Application routes — a handle here would shadow a real page.
  'about', 'account', 'admin', 'api', 'app', 'assets', 'auth', 'beats', 'billing',
  'blog', 'careers', 'cart', 'checkout', 'collections', 'contact', 'cookies',
  'dashboard', 'discover', 'docs', 'download', 'downloads', 'explore', 'faq',
  'feed', 'files', 'help', 'home', 'imprint', 'inbox', 'invite', 'jobs',
  'legal', 'library', 'licence', 'licences', 'license', 'licenses', 'login',
  'logout', 'media', 'messages', 'new', 'notifications', 'offers', 'onboarding',
  'orders', 'password', 'payments', 'press', 'pricing', 'privacy', 'projects',
  'register', 'reset', 'rights', 'search', 'services', 'settings', 'signin',
  'signout', 'signup', 'static', 'status', 'store', 'studio', 'support',
  'terms', 'tracks', 'u', 'upload', 'verify',
  // Identity that would be misleading to hold.
  'roro', 'roroapp', 'roroteam', 'roroofficial', 'official', 'staff', 'team',
  'moderator', 'moderation', 'security', 'abuse', 'legalteam', 'trust',
  'administrator', 'root', 'system', 'noreply', 'no-reply', 'postmaster',
  'webmaster', 'billingteam', 'payments-team',
]

const RESERVED_SET = new Set(RESERVED_HANDLES)

/** Characters that look alike in most UI fonts, folded to a canonical form. */
const CONFUSABLES: Record<string, string> = {
  '0': 'o', '1': 'l', '3': 'e', '4': 'a', '5': 's', '7': 't', '8': 'b',
  'ı': 'i', 'ł': 'l', 'ø': 'o', 'đ': 'd',
}

/**
 * The stored form: lowercase ASCII, `_` collapsed away, accents stripped.
 * Two handles that normalise to the same value are treated as the same handle.
 */
export function normalizeHandle(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '') // strip combining accents
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '')
    .replace(/[._-]+/g, '')
}

/**
 * A stricter fold used only for impersonation checks: confusable characters are
 * mapped together so `n0vas0und` collides with `novasound`.
 */
export function confusableKey(input: string): string {
  const normalized = normalizeHandle(input)
  return [...normalized].map((char) => CONFUSABLES[char] ?? char).join('')
}

export type HandleProblem =
  | 'TOO_SHORT'
  | 'TOO_LONG'
  | 'INVALID_CHARACTERS'
  | 'RESERVED'
  | 'LEADING_OR_TRAILING_SEPARATOR'
  | 'CONSECUTIVE_SEPARATORS'
  | 'NUMERIC_ONLY'

export interface HandleValidation {
  ok: boolean
  problem?: HandleProblem
  message?: string
  /** The value to store in `User.handle`. */
  normalized: string
  /** The value to store in `User.handleDisplay`. */
  display: string
  confusable: string
}

const MESSAGES: Record<HandleProblem, string> = {
  TOO_SHORT: `Handles must be at least ${HANDLE_MIN_LENGTH} characters.`,
  TOO_LONG: `Handles must be at most ${HANDLE_MAX_LENGTH} characters.`,
  INVALID_CHARACTERS: 'Handles can use letters, numbers, dots, underscores and hyphens.',
  RESERVED: 'That handle is reserved.',
  LEADING_OR_TRAILING_SEPARATOR: 'Handles cannot start or end with a dot, underscore or hyphen.',
  CONSECUTIVE_SEPARATORS: 'Handles cannot contain two separators in a row.',
  NUMERIC_ONLY: 'Handles must contain at least one letter.',
}

export function validateHandle(input: string): HandleValidation {
  const display = input.trim().replace(/^@/, '')
  const normalized = normalizeHandle(display)
  const confusable = confusableKey(display)

  const fail = (problem: HandleProblem): HandleValidation => ({
    ok: false,
    problem,
    message: MESSAGES[problem],
    normalized,
    display,
    confusable,
  })

  if (!/^[A-Za-z0-9._-]+$/.test(display)) return fail('INVALID_CHARACTERS')
  if (/^[._-]|[._-]$/.test(display)) return fail('LEADING_OR_TRAILING_SEPARATOR')
  if (/[._-]{2,}/.test(display)) return fail('CONSECUTIVE_SEPARATORS')
  if (display.length < HANDLE_MIN_LENGTH) return fail('TOO_SHORT')
  if (display.length > HANDLE_MAX_LENGTH) return fail('TOO_LONG')
  if (normalized.length < HANDLE_MIN_LENGTH) return fail('TOO_SHORT')
  if (!/[a-z]/.test(normalized)) return fail('NUMERIC_ONLY')
  if (RESERVED_SET.has(normalized)) return fail('RESERVED')

  return { ok: true, normalized, display, confusable }
}

export function isReservedHandle(input: string): boolean {
  return RESERVED_SET.has(normalizeHandle(input))
}

/** Turn a display name into a first-guess handle for signup. */
export function suggestHandle(displayName: string, salt = ''): string {
  const base = normalizeHandle(displayName).slice(0, HANDLE_MAX_LENGTH - 4)
  const candidate = base.length >= HANDLE_MIN_LENGTH ? base : `${base}producer`
  return `${candidate}${salt}`.slice(0, HANDLE_MAX_LENGTH)
}

/** Email normalisation for the unique index — case folding only, no aliasing. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

/** URL-safe slug for tracks, services and collections. */
export function slugify(input: string, maxLength = 60): string {
  const slug = input
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLength)
    .replace(/-+$/g, '')
  return slug || 'untitled'
}
