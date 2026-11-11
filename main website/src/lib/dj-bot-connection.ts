import 'server-only'
import { getEnv } from './env'

export type DjConnection = { websiteOrigins: readonly string[]; upstreamOrigin: string }
export function djConnection(): DjConnection {
  const env = getEnv()
  return { websiteOrigins: env.djWebsiteOrigins, upstreamOrigin: env.djUpstreamOrigin }
}
export function permittedDjOrigin(url: URL, connection: DjConnection): boolean {
  return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || connection.websiteOrigins.includes(url.origin)
}

/** Resolve the browser-facing authority without trusting forwarded headers.
 * Next's request URL may name an internal HTTP listener behind public HTTPS.
 * Public authorities must be explicitly configured; local aliases stay local.
 */
export function resolveDjRequestOrigin(request: Request, connection: DjConnection, allowLoopback = true): string | null {
  const internal = new URL(request.url)
  const authority = request.headers.get('host') ?? internal.host
  function authorityUrl(protocol: string): URL | null {
    if (!['http:', 'https:'].includes(protocol) || authority.trim() !== authority) return null
    // A Host header is an authority, never a URL. URL() silently strips empty
    // userinfo, slashes and dot paths, and canonicalizes unusual IPv4 forms.
    // Reject those spellings before parsing so they cannot acquire access to
    // an explicitly trusted website or a bounded loopback alias.
    const parts = /^(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9._-]+)(?::([0-9]{1,5}))?$/.exec(authority)
    if (!parts) return null
    try {
      const url = new URL(`${protocol}//${authority}`)
      return url.hostname === parts[1].toLowerCase() && !url.username && !url.password
        && url.pathname === '/' && !url.search && !url.hash ? url : null
    } catch { return null }
  }
  for (const configured of connection.websiteOrigins) {
    try {
      const allowed = new URL(configured)
      const actual = authorityUrl(allowed.protocol)
      if (allowed.origin === configured && actual?.host === allowed.host) return allowed.origin
    } catch { /* Invalid configuration never grants an origin. */ }
  }
  const actual = authorityUrl(internal.protocol)
  const local = ['localhost', '127.0.0.1', '[::1]']
  return allowLoopback && actual && local.includes(internal.hostname) && local.includes(actual.hostname)
    && actual.port === internal.port ? actual.origin : null
}
