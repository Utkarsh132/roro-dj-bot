import 'server-only'
import { AsyncLocalStorage } from 'node:async_hooks'
import { NextResponse, type NextRequest } from 'next/server'
import { assertCsrf, requireUser, type SessionUser } from '@/lib/auth'
import { AppError, toAppError } from '@/lib/errors'
import {
  enforceRateLimit,
  rateLimitHeaders,
  type RateLimitKey,
  type RateLimitResult,
  type RateLimitRule,
} from '@/lib/rate-limit'
import { parseJsonBody, parseOrThrow, parseSearchParams, z } from '@/lib/validation'

/**
 * The HTTP boundary.
 *
 * Every Route Handler is wrapped by `route` or `mutation`, which gives the API
 * three properties uniformly rather than per-file:
 *
 *   * **One error shape.** Anything thrown becomes an `AppError` via
 *     `toAppError` and is serialised with `toJSON()`, which deliberately omits
 *     `logDetail`. A stack trace, a Prisma message or a provider's reason
 *     string never reaches a client — those go to the server log only.
 *   * **CSRF on every state change.** `mutation` asserts the double-submit
 *     token before the handler runs, so a handler cannot forget it.
 *   * **Honest rate-limit headers.** `withRateLimit` records the consumption in
 *     request-scoped storage, and the wrapper attaches the headers to whatever
 *     the handler returned — including the 429 the limiter itself threw.
 *
 * Handlers stay thin on purpose: authenticate, parse with a strict schema,
 * delegate to a service. No business logic lives in this layer.
 */

// ---------------------------------------------------------------------------
// Request-scoped state
// ---------------------------------------------------------------------------

interface RequestState {
  rateLimit: RateLimitResult | null
}

const requestState = new AsyncLocalStorage<RequestState>()

// ---------------------------------------------------------------------------
// Handler types
// ---------------------------------------------------------------------------

/** Next 16 hands route params as a promise. */
export interface RouteContext<P> {
  params: Promise<P>
}

export type RouteHandler<P> = (
  request: NextRequest,
  context: RouteContext<P>,
) => Promise<Response> | Response

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

export function json<T>(data: T, init?: ResponseInit): NextResponse {
  return NextResponse.json(data, init)
}

export function created<T>(data: T): NextResponse {
  return NextResponse.json(data, { status: 201 })
}

export function accepted<T>(data: T): NextResponse {
  return NextResponse.json(data, { status: 202 })
}

export function noContent(): NextResponse {
  return new NextResponse(null, { status: 204 })
}

/**
 * Redirect to a storage URL. Relative targets are resolved against the request
 * so a provider that returns a path still produces a valid `Location`.
 */
export function redirectTo(
  request: NextRequest,
  url: string,
  status: 302 | 303 | 307 = 302,
): NextResponse {
  const response = NextResponse.redirect(new URL(url, request.url), status)
  // Signed URLs are per-viewer and short-lived; a shared cache must not keep one.
  response.headers.set('Cache-Control', 'private, no-store')
  return response
}

// ---------------------------------------------------------------------------
// Handler helpers
// ---------------------------------------------------------------------------

/** Require a signed-in user. Throws a 401 `AppError` otherwise. */
export async function requireAuthed(): Promise<SessionUser> {
  return requireUser()
}

/**
 * Consume one unit against a named limit and remember the result, so the
 * wrapper can advertise the remaining budget on the response.
 */
export async function withRateLimit(
  name: RateLimitKey,
  identifier: string,
  overrides?: Partial<RateLimitRule>,
): Promise<RateLimitResult> {
  try {
    const result = await enforceRateLimit(name, identifier, overrides)
    record(result)
    return result
  } catch (error) {
    if (error instanceof AppError && error.code === 'RATE_LIMITED') {
      record({
        allowed: false,
        remaining: 0,
        limit: 0,
        retryAfterSeconds: error.retryAfterSeconds ?? 0,
        resetAt: new Date(Date.now() + (error.retryAfterSeconds ?? 0) * 1000),
      })
    }
    throw error
  }
}

function record(result: RateLimitResult): void {
  const state = requestState.getStore()
  if (state) state.rateLimit = result
}

/** Parse a JSON body with a strict schema. Malformed JSON is a 422, not a 500. */
export async function readJson<S extends z.ZodTypeAny>(
  request: Request,
  schema: S,
): Promise<z.infer<S>> {
  return parseJsonBody(request, schema)
}

/** Parse the query string with a strict schema. */
export function readQuery<S extends z.ZodTypeAny>(request: Request, schema: S): z.infer<S> {
  return parseSearchParams(new URL(request.url).searchParams, schema)
}

/** Parse route params with a strict schema — path segments are user input too. */
export async function readParams<S extends z.ZodTypeAny, P>(
  params: Promise<P>,
  schema: S,
): Promise<z.infer<S>> {
  return parseOrThrow(schema, await params)
}

// ---------------------------------------------------------------------------
// Wrappers
// ---------------------------------------------------------------------------

function applyHeaders(response: Response, headers: Record<string, string>): void {
  for (const [key, value] of Object.entries(headers)) {
    try {
      response.headers.set(key, value)
    } catch {
      // A response with immutable headers (a redirect clone) is not worth failing over.
    }
  }
}

/**
 * Server-side logging. The client already has the safe message; this is the
 * only place the unsafe detail is allowed to exist.
 */
function logFailure(request: NextRequest, error: AppError, thrown: unknown): void {
  let path = 'unknown'
  try {
    path = new URL(request.url).pathname
  } catch {
    // Leave the placeholder.
  }

  const context = {
    method: request.method,
    path,
    code: error.code,
    status: error.status,
    ...(error.logDetail === undefined ? {} : { detail: error.logDetail }),
  }

  if (error.status >= 500) {
    console.error('[api] request failed', context, thrown instanceof Error ? thrown.stack : thrown)
  } else {
    console.warn('[api] request rejected', context)
  }
}

function errorResponse(error: AppError): NextResponse {
  const response = NextResponse.json(error.toJSON(), { status: error.status })
  if (typeof error.retryAfterSeconds === 'number') {
    response.headers.set('Retry-After', String(Math.max(0, Math.ceil(error.retryAfterSeconds))))
  }
  return response
}

function wrap<P>(handler: RouteHandler<P>, options: { csrf: boolean }): RouteHandler<P> {
  return async (request, context) => {
    const state: RequestState = { rateLimit: null }

    try {
      return await requestState.run(state, async () => {
        // Checked before the handler, so no state-changing code can run against
        // an unverified request.
        if (options.csrf) await assertCsrf(request)
        const response = await handler(request, context)
        if (state.rateLimit) applyHeaders(response, rateLimitHeaders(state.rateLimit))
        return response
      })
    } catch (thrown) {
      const error = toAppError(thrown)
      logFailure(request, error, thrown)
      const response = errorResponse(error)
      if (state.rateLimit) applyHeaders(response, rateLimitHeaders(state.rateLimit))
      return response
    }
  }
}

/** Wrap a read-only handler. */
export function route<P = unknown>(handler: RouteHandler<P>): RouteHandler<P> {
  return wrap(handler, { csrf: false })
}

/** Wrap a state-changing handler. Asserts CSRF before the handler runs. */
export function mutation<P = unknown>(handler: RouteHandler<P>): RouteHandler<P> {
  return wrap(handler, { csrf: true })
}

// ---------------------------------------------------------------------------
// Small shared parsing pieces
// ---------------------------------------------------------------------------

/** A query flag: `?x=1`, `?x=true`. */
export const queryFlag = z
  .enum(['true', 'false', '1', '0'])
  .transform((value) => value === 'true' || value === '1')

/** Comma-separated or repeated query values, bounded and de-duplicated. */
export function queryList(max = 12) {
  return z
    .union([z.string(), z.array(z.string())])
    .transform((value) =>
      [
        ...new Set(
          (Array.isArray(value) ? value : value.split(','))
            .map((part) => part.trim())
            .filter((part) => part.length > 0),
        ),
      ].slice(0, max),
    )
}

/** ISO-3166 alpha-2, as declared by the caller. */
export const countryCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{2}$/, 'Enter a two-letter country code.')

/**
 * The country an edge proxy attached to the request. Never taken from a body:
 * a buyer must not be able to choose their own tax jurisdiction.
 */
export function edgeCountry(request: NextRequest): string | null {
  const raw =
    request.headers.get('x-vercel-ip-country') ??
    request.headers.get('cf-ipcountry') ??
    request.headers.get('x-country-code')
  if (!raw) return null
  const parsed = countryCodeSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}
