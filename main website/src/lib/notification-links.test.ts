import { readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { notificationLink } from './notification-links'

/**
 * Every notification link must resolve to a route that exists.
 *
 * This reads the App Router directory rather than hardcoding a list, so it
 * stays true when pages move. It is the guard against the bug it was written
 * for: notification URLs were authored as inline strings at each call site and
 * silently fell out of step with the router, leaving most of the notification
 * list pointing at 404s.
 */

const APP_DIR = path.resolve(__dirname, '../app')

/** Collect the route pattern of every page.tsx under src/app. */
function collectRoutes(dir: string, prefix = ''): string[] {
  const routes: string[] = []

  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)

    if (entry === 'page.tsx') {
      routes.push(prefix === '' ? '/' : prefix)
      continue
    }
    if (!statSync(full).isDirectory()) continue
    // Private folders are not routable.
    if (entry.startsWith('_')) continue
    // Route groups organise files without adding a path segment.
    const segment = /^\(.*\)$/.test(entry) ? '' : `/${entry}`
    routes.push(...collectRoutes(full, prefix + segment))
  }

  return routes
}

const ROUTES = collectRoutes(APP_DIR)

/** Turn `/app/orders/[id]` into a matcher; `[...x]` swallows the rest. */
function toMatcher(route: string): RegExp {
  const source = route
    .split('/')
    .map((segment) => {
      if (/^\[\.\.\..+\]$/.test(segment)) return '.+'
      if (/^\[.+\]$/.test(segment)) return '[^/]+'
      return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    })
    .join('/')
  return new RegExp(`^${source}$`)
}

const MATCHERS = ROUTES.map(toMatcher)

function resolves(url: string): boolean {
  const pathname = url.split(/[?#]/)[0]
  return MATCHERS.some((matcher) => matcher.test(pathname))
}

describe('route collection', () => {
  it('finds the app router pages', () => {
    // A guard on the guard: if this ever collected nothing, every assertion
    // below would fail open and the suite would prove nothing.
    expect(ROUTES.length).toBeGreaterThan(20)
    expect(ROUTES).toContain('/')
  })

  it('strips route groups from the path', () => {
    // /signin lives at src/app/(auth)/signin — the group adds no segment.
    expect(ROUTES).toContain('/signin')
    expect(ROUTES.some((route) => route.includes('('))).toBe(false)
  })
})

describe('every notification link resolves to a real route', () => {
  const cases: [string, string][] = [
    ['profile', notificationLink.profile('nadia')],
    ['connectionRequests', notificationLink.connectionRequests()],
    ['conversation', notificationLink.conversation('conv_123')],
    ['project', notificationLink.project('proj_123')],
    ['order', notificationLink.order('ord_123')],
    ['sales', notificationLink.sales()],
    ['post', notificationLink.post('post_123')],
    ['track', notificationLink.track('midnight-u-bahn')],
    ['adminCopyrightReport', notificationLink.adminCopyrightReport('rep_123')],
    ['adminDispute', notificationLink.adminDispute('dis_123')],
  ]

  for (const [name, url] of cases) {
    it(`${name} → ${url}`, () => {
      expect(resolves(url), `${url} does not match any route in src/app`).toBe(true)
    })
  }
})

describe('the paths this replaced are genuinely gone', () => {
  // These are the exact strings that were being written into notifications.
  // Asserting they do *not* resolve documents why the module exists, and would
  // catch someone reintroducing one of them as a "fix".
  const broken = [
    '/@nadia',
    '/network/requests',
    '/messages/conv_123',
    '/projects/proj_123',
    '/orders/ord_123',
    '/dashboard/sales',
    '/posts/post_123',
    '/copyright/rep_123',
    '/disputes/dis_123',
  ]

  for (const url of broken) {
    it(`${url} is not a route`, () => {
      expect(resolves(url)).toBe(false)
    })
  }
})
