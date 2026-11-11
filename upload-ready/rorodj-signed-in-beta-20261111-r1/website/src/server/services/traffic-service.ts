import 'server-only'
import { headers } from 'next/headers'
import { db, type DbClient } from '@/lib/db'
import { visitorKey, getCurrentUser } from '@/lib/auth'

/**
 * Server-side traffic measurement.
 *
 * No cookie, no third-party script, no device id. Requests are grouped by the
 * same pseudonymised visitor key sessions already use, so this can count people
 * without identifying them — which is what keeps it inside the boundary the
 * privacy policy describes and why the site still needs no consent banner.
 */

/**
 * Requests that are obviously automated.
 *
 * Not a security control — a crawler that wants to look human will. It exists
 * so the numbers mean something: with near-zero real users, unfiltered bot
 * traffic does not skew the figures, it *is* the figures.
 */
const BOT_PATTERN =
  /bot|crawl|spider|slurp|bing|duckduck|baidu|yandex|facebookexternalhit|embedly|preview|monitor|uptime|curl|wget|python-requests|headless|lighthouse|pingdom|semrush|ahrefs|dataprovider|scrapy/i

/** Paths that are not pages a person looked at. */
function isCountable(path: string): boolean {
  return !(
    path.startsWith('/api/') ||
    path.startsWith('/_next/') ||
    path === '/robots.txt' ||
    path === '/sitemap.xml' ||
    path === '/favicon.ico'
  )
}

/**
 * Record one page view. Never throws.
 *
 * Analytics must not be able to take a page down: a failed insert here is a
 * missing row in a chart, and a thrown error is a 500 on a page someone is
 * trying to read. The whole thing is wrapped accordingly.
 */
export async function recordPageView(path: string, client: DbClient = db): Promise<void> {
  try {
    if (!isCountable(path)) return

    const headerList = await headers()
    const agent = headerList.get('user-agent') ?? ''
    if (!agent || BOT_PATTERN.test(agent)) return

    // Host only. A full referrer URL can carry the search terms someone used to
    // find the site, which is more than is needed to know where they came from.
    let referrerHost: string | null = null
    const referrer = headerList.get('referer')
    if (referrer) {
      try {
        const host = new URL(referrer).host
        referrerHost = host || null
      } catch {
        referrerHost = null
      }
    }

    const [key, user] = await Promise.all([visitorKey(), getCurrentUser()])

    await client.pageView.create({
      data: {
        path: path.split('?')[0].slice(0, 300),
        visitorKey: key,
        userId: user?.id ?? null,
        referrerHost: referrerHost?.slice(0, 200) ?? null,
      },
    })
  } catch {
    // Deliberately silent. See above.
  }
}

export interface TrafficSummary {
  pageViews: number
  visitors: number
  /**
   * Share of visitor-days that saw exactly one page, 0–1.
   *
   * A visitor-day rather than a strict session: a proper session needs an
   * inactivity window and a state machine, and on a site this size the daily
   * approximation moves the number by very little while costing one query
   * instead of a job. Worth revisiting if traffic ever justifies it — and worth
   * remembering it is an approximation before anyone reports it as gospel.
   */
  bounceRate: number
  signedInViews: number
  topPaths: { path: string; views: number }[]
  topReferrers: { host: string; views: number }[]
  daily: { day: string; views: number; visitors: number }[]
}

export async function trafficSummary(days: number, client: DbClient = db): Promise<TrafficSummary> {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000)

  const [pageViews, visitorRows, signedInViews, pathRows, referrerRows, dailyRows, bounceRows] =
    await Promise.all([
      client.pageView.count({ where: { createdAt: { gte: since } } }),
      client.pageView.findMany({
        where: { createdAt: { gte: since } },
        distinct: ['visitorKey'],
        select: { visitorKey: true },
      }),
      client.pageView.count({ where: { createdAt: { gte: since }, userId: { not: null } } }),
      client.pageView.groupBy({
        by: ['path'],
        where: { createdAt: { gte: since } },
        _count: { _all: true },
        orderBy: { _count: { path: 'desc' } },
        take: 10,
      }),
      client.pageView.groupBy({
        by: ['referrerHost'],
        where: { createdAt: { gte: since }, referrerHost: { not: null } },
        _count: { _all: true },
        orderBy: { _count: { referrerHost: 'desc' } },
        take: 10,
      }),
      client.$queryRaw<{ day: Date; views: bigint; visitors: bigint }[]>`
        SELECT date_trunc('day', "createdAt") AS day,
               count(*) AS views,
               count(DISTINCT "visitorKey") AS visitors
        FROM "PageView"
        WHERE "createdAt" >= ${since}
        GROUP BY 1
        ORDER BY 1 ASC
      `,
      client.$queryRaw<{ single: bigint; total: bigint }[]>`
        SELECT
          count(*) FILTER (WHERE views = 1) AS single,
          count(*) AS total
        FROM (
          SELECT "visitorKey", date_trunc('day', "createdAt") AS day, count(*) AS views
          FROM "PageView"
          WHERE "createdAt" >= ${since}
          GROUP BY 1, 2
        ) AS per_visitor_day
      `,
    ])

  const bounce = bounceRows[0]
  const total = Number(bounce?.total ?? 0)

  return {
    pageViews,
    visitors: visitorRows.length,
    bounceRate: total > 0 ? Number(bounce?.single ?? 0) / total : 0,
    signedInViews,
    topPaths: pathRows.map((row) => ({ path: row.path, views: row._count._all })),
    topReferrers: referrerRows.map((row) => ({
      host: row.referrerHost ?? 'direct',
      views: row._count._all,
    })),
    daily: dailyRows.map((row) => ({
      day: row.day.toISOString().slice(0, 10),
      views: Number(row.views),
      visitors: Number(row.visitors),
    })),
  }
}
