'use client'

/**
 * Browser-side calls into the cart and checkout routes.
 *
 * `@/lib/auth` is `server-only`, so the double-submit CSRF pair is named again
 * here rather than imported. Every state-changing route asserts that the
 * `x-roro-csrf` header matches the `roro_csrf` cookie.
 */

const CSRF_COOKIE = 'roro_csrf'
const CSRF_HEADER = 'x-roro-csrf'

export function csrfToken(): string {
  for (const part of document.cookie.split(';')) {
    const raw = part.trim()
    const eq = raw.indexOf('=')
    if (eq > 0 && raw.slice(0, eq) === CSRF_COOKIE) return decodeURIComponent(raw.slice(eq + 1))
  }
  return ''
}

interface ApiErrorBody {
  error?: { code?: string; message?: string }
}

/**
 * Send a mutation and surface the API's own message on failure. The error
 * envelope is written for the buyer ("This licence tier is no longer offered"),
 * so it is shown verbatim instead of a generic failure string.
 */
export async function sendJson<T>(
  path: string,
  method: 'POST' | 'PATCH' | 'DELETE',
  body?: unknown,
): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: {
      [CSRF_HEADER]: csrfToken(),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })

  if (!response.ok) {
    let message = `That did not work (${response.status}). Please try again.`
    try {
      const parsed = (await response.json()) as ApiErrorBody
      if (parsed.error?.message) message = parsed.error.message
    } catch {
      // A non-JSON body (a proxy error page, say) leaves the status message.
    }
    throw new Error(message)
  }

  if (response.status === 204) return undefined as unknown as T
  return (await response.json()) as T
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong. Please try again.'
}
