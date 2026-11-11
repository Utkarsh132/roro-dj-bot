/**
 * Application error taxonomy.
 *
 * Every error carries an HTTP status and a stable machine-readable `code`, so
 * route handlers can serialise failures uniformly and clients can branch on the
 * code rather than parsing prose. Messages are safe to show to the end user;
 * anything sensitive belongs in `logDetail`, which is never serialised to the
 * response body.
 */

export type ErrorCode =
  | 'BAD_REQUEST'
  | 'VALIDATION_FAILED'
  | 'UNAUTHENTICATED'
  | 'EMAIL_NOT_VERIFIED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'GONE'
  | 'PRECONDITION_FAILED'
  | 'PAYLOAD_TOO_LARGE'
  | 'REQUEST_TIMEOUT'
  | 'UNSUPPORTED_MEDIA_TYPE'
  | 'RATE_LIMITED'
  | 'CAPACITY_EXCEEDED'
  | 'DEPENDENCY_UNAVAILABLE'
  | 'ACCOUNT_RESTRICTED'
  | 'FEATURE_DISABLED'
  | 'PAYMENT_FAILED'
  | 'INTERNAL'
  | 'NOT_IMPLEMENTED'

const STATUS_BY_CODE: Record<ErrorCode, number> = {
  BAD_REQUEST: 400,
  VALIDATION_FAILED: 422,
  UNAUTHENTICATED: 401,
  EMAIL_NOT_VERIFIED: 403,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  GONE: 410,
  PRECONDITION_FAILED: 412,
  PAYLOAD_TOO_LARGE: 413,
  REQUEST_TIMEOUT: 408,
  UNSUPPORTED_MEDIA_TYPE: 415,
  RATE_LIMITED: 429,
  CAPACITY_EXCEEDED: 503,
  DEPENDENCY_UNAVAILABLE: 503,
  ACCOUNT_RESTRICTED: 403,
  FEATURE_DISABLED: 403,
  PAYMENT_FAILED: 402,
  INTERNAL: 500,
  NOT_IMPLEMENTED: 501,
}

export class AppError extends Error {
  readonly code: ErrorCode
  readonly status: number
  /** Field-keyed messages, for form rendering. */
  readonly fieldErrors?: Record<string, string[]>
  /** Extra context for logs only — never included in an HTTP response. */
  readonly logDetail?: unknown
  readonly retryAfterSeconds?: number

  constructor(
    code: ErrorCode,
    message: string,
    options: {
      fieldErrors?: Record<string, string[]>
      logDetail?: unknown
      retryAfterSeconds?: number
      cause?: unknown
    } = {},
  ) {
    super(message, { cause: options.cause })
    this.name = 'AppError'
    this.code = code
    this.status = STATUS_BY_CODE[code]
    this.fieldErrors = options.fieldErrors
    this.logDetail = options.logDetail
    this.retryAfterSeconds = options.retryAfterSeconds
  }

  /** Response-safe shape. Deliberately omits `logDetail`. */
  toJSON() {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.fieldErrors ? { fieldErrors: this.fieldErrors } : {}),
      },
    }
  }
}

export const badRequest = (message = 'The request could not be processed.', logDetail?: unknown) =>
  new AppError('BAD_REQUEST', message, { logDetail })

export const validationFailed = (fieldErrors: Record<string, string[]>, message = 'Please correct the highlighted fields.') =>
  new AppError('VALIDATION_FAILED', message, { fieldErrors })

export const unauthenticated = (message = 'Please sign in to continue.') =>
  new AppError('UNAUTHENTICATED', message)

export const forbidden = (message = 'You do not have access to this resource.', logDetail?: unknown) =>
  new AppError('FORBIDDEN', message, { logDetail })

export const notFound = (message = 'Not found.', logDetail?: unknown) =>
  new AppError('NOT_FOUND', message, { logDetail })

export const conflict = (message: string, logDetail?: unknown) =>
  new AppError('CONFLICT', message, { logDetail })

export const preconditionFailed = (message: string, logDetail?: unknown) =>
  new AppError('PRECONDITION_FAILED', message, { logDetail })

export const rateLimited = (retryAfterSeconds: number, message = 'Too many requests. Please slow down.') =>
  new AppError('RATE_LIMITED', message, { retryAfterSeconds })

export const featureDisabled = (flag: string) =>
  new AppError('FEATURE_DISABLED', 'This feature is not currently available.', { logDetail: { flag } })

export const notImplemented = (what: string) =>
  new AppError('NOT_IMPLEMENTED', `${what} is not available yet.`, { logDetail: { what } })

export const internal = (message = 'Something went wrong on our side.', cause?: unknown) =>
  new AppError('INTERNAL', message, { cause, logDetail: cause })

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError
}

/**
 * Normalise any thrown value into an AppError. Unknown errors become a generic
 * 500 so internal messages and stack traces never leak to a client.
 */
export function toAppError(error: unknown): AppError {
  if (isAppError(error)) return error
  if (error instanceof Error) return internal(undefined, error)
  return internal(undefined, error)
}
