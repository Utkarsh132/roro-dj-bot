import 'server-only'
import type { AnalyticsEvent, OrderStatus, Prisma, ProfileView } from '@/generated/prisma'
import type { SessionUser } from '@/lib/auth'
import { db, type DbClient } from '@/lib/db'
import { badRequest, forbidden, unauthenticated } from '@/lib/errors'

/**
 * Analytics.
 *
 * Two hard rules shape this file.
 *
 * Privacy: an event carries a type, an optional subject, and low-cardinality
 * context from a fixed whitelist. Anything free-form — a search string, a
 * referrer URL, a device fingerprint — is dropped rather than stored, because
 * an event table with per-user detail becomes a tracking database nobody
 * consented to, and a "just this once" property is how that starts.
 *
 * Honesty: every dashboard number is counted from a row that exists. Metrics
 * with no data return zero; a *rate* with no denominator returns null, because
 * "0% of nothing" is a claim the data does not support and the UI must say
 * "no data yet" instead.
 *
 * All timestamps are handled in UTC so a rollup is the same regardless of who
 * runs it.
 */

// ---------------------------------------------------------------------------
// Event whitelist
// ---------------------------------------------------------------------------

export const ANALYTICS_EVENT_TYPES = [
  'profile_view',
  'track_view',
  'track_play_started',
  'track_play_eligible',
  'track_saved',
  'track_shared',
  'service_view',
  'search_performed',
  'search_result_clicked',
  'autocomplete_selected',
  'recommendation_shown',
  'recommendation_clicked',
  'enquiry_started',
  'offer_sent',
  'offer_accepted',
  'project_requested',
  'project_completed',
  'cart_item_added',
  'checkout_started',
  'order_paid',
  'licence_issued',
  'follow_created',
  'signup_completed',
] as const

export type AnalyticsEventType = (typeof ANALYTICS_EVENT_TYPES)[number]

export function isAnalyticsEventType(value: string): value is AnalyticsEventType {
  return (ANALYTICS_EVENT_TYPES as readonly string[]).includes(value)
}

export type AnalyticsPropertyValue = string | number | boolean

type PropertySpec =
  | { kind: 'enum'; values: readonly string[] }
  | { kind: 'boolean' }
  | { kind: 'int'; min: number; max: number }
  /** A slug drawn from a curated taxonomy — bounded in practice, shape-checked here. */
  | { kind: 'slug'; maxLength: number }

/** Where in the product something happened. Deliberately a closed list. */
export const ANALYTICS_SURFACES = [
  'home',
  'feed',
  'search',
  'autocomplete',
  'browse',
  'profile',
  'track_page',
  'service_page',
  'collection',
  'cart',
  'checkout',
  'messages',
  'project',
  'dashboard',
  'email',
  'share_link',
  'direct',
  'recommendation',
] as const

/**
 * The only properties an event may carry. A key that is not here, or a value
 * that does not fit its spec, is dropped — analytics must never be able to
 * break the flow that emitted it, and must never smuggle in free text.
 */
export const ANALYTICS_PROPERTY_SPECS: Record<string, PropertySpec> = {
  source: { kind: 'enum', values: ANALYTICS_SURFACES },
  surface: { kind: 'enum', values: ANALYTICS_SURFACES },
  entityType: { kind: 'enum', values: ['TRACK', 'SERVICE', 'PROFILE', 'POST', 'PROJECT', 'ORDER'] },
  result: { kind: 'enum', values: ['success', 'failure', 'cancelled'] },
  licenceTier: { kind: 'enum', values: ['BASIC', 'STANDARD', 'PREMIUM', 'SINGLE', 'EXCLUSIVE'] },
  durationBucket: { kind: 'enum', values: ['0-15s', '15-30s', '30-60s', '60s+'] },
  priceBucket: { kind: 'enum', values: ['free', 'under-25', '25-50', '50-100', '100-250', '250-plus'] },
  reasonCode: { kind: 'slug', maxLength: 32 },
  variant: { kind: 'slug', maxLength: 24 },
  genre: { kind: 'slug', maxLength: 32 },
  mood: { kind: 'slug', maxLength: 32 },
  // Ranks and counts, bounded so a caller cannot use one as a numeric id.
  position: { kind: 'int', min: 0, max: 99 },
  resultCount: { kind: 'int', min: 0, max: 1_000 },
  filterCount: { kind: 'int', min: 0, max: 50 },
  queryLength: { kind: 'int', min: 0, max: 200 },
  hasQuery: { kind: 'boolean' },
  isExclusive: { kind: 'boolean' },
  isInstrumental: { kind: 'boolean' },
  isRepeatCustomer: { kind: 'boolean' },
}

const SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]*$/

function coerceProperty(spec: PropertySpec, value: unknown): AnalyticsPropertyValue | null {
  switch (spec.kind) {
    case 'boolean':
      return typeof value === 'boolean' ? value : null
    case 'int':
      if (typeof value !== 'number' || !Number.isInteger(value)) return null
      return value >= spec.min && value <= spec.max ? value : null
    case 'enum':
      return typeof value === 'string' && spec.values.includes(value) ? value : null
    case 'slug': {
      if (typeof value !== 'string') return null
      const slug = value.trim().toLowerCase()
      return slug.length > 0 && slug.length <= spec.maxLength && SLUG_PATTERN.test(slug) ? slug : null
    }
  }
}

export interface SanitisedProperties {
  properties: Record<string, AnalyticsPropertyValue>
  /** Keys that were dropped, so a caller can assert on them in tests. */
  rejected: string[]
}

/** Whitelist-filter event context. Pure, so the rules are testable directly. */
export function sanitiseProperties(input: Record<string, unknown> | undefined | null): SanitisedProperties {
  const properties: Record<string, AnalyticsPropertyValue> = {}
  const rejected: string[] = []
  if (!input) return { properties, rejected }

  for (const [key, value] of Object.entries(input)) {
    const spec = ANALYTICS_PROPERTY_SPECS[key]
    if (!spec) {
      rejected.push(key)
      continue
    }
    const coerced = coerceProperty(spec, value)
    if (coerced === null) {
      rejected.push(key)
      continue
    }
    properties[key] = coerced
  }

  return { properties, rejected }
}

// ---------------------------------------------------------------------------
// Writing events
// ---------------------------------------------------------------------------

export interface TrackEventInput {
  userId?: string | null
  subjectId?: string | null
  subjectType?: string | null
  properties?: Record<string, unknown> | null
}

/**
 * Record one event.
 *
 * An unknown *type* throws: types are a closed union, so a bad one is a bug at
 * the call site or junk from an untrusted client, and neither should silently
 * become a row. Unknown *properties* are dropped instead — losing context is
 * always better than losing the event or breaking the user's action.
 */
export async function trackEvent(
  type: AnalyticsEventType,
  input: TrackEventInput = {},
  client: DbClient = db,
): Promise<AnalyticsEvent> {
  if (!isAnalyticsEventType(type)) throw badRequest('Unknown analytics event type.', { type })

  const { properties } = sanitiseProperties(input.properties)

  return client.analyticsEvent.create({
    data: {
      type,
      userId: input.userId ?? null,
      subjectId: input.subjectId ?? null,
      subjectType: input.subjectType ?? null,
      properties: Object.keys(properties).length > 0 ? (properties as Prisma.InputJsonValue) : undefined,
    },
  })
}

/**
 * Record a profile view.
 *
 * `visitorKey` is the salted, non-reversible key from `@/lib/auth` — never an
 * IP. The unique constraint on (subjectId, visitorKey, source) does the
 * deduplication in the database, so a refresh loop cannot inflate the count and
 * two concurrent requests cannot both win. Returns null when the view was a
 * duplicate, which is also the signal not to bump the denormalised counter.
 *
 * `source` is defaulted rather than left null on purpose: Postgres treats NULLs
 * as distinct in a unique index, so a null source would silently switch the
 * deduplication off for exactly the case that needs it most — direct traffic.
 */
export const DEFAULT_VIEW_SOURCE = 'direct'

export async function recordProfileView(
  subjectId: string,
  viewerId: string | null,
  visitorKey: string,
  source: string = DEFAULT_VIEW_SOURCE,
  client: DbClient = db,
): Promise<ProfileView | null> {
  // Self-views are not views; counting them would let anyone inflate their own
  // profile numbers with a refresh.
  if (viewerId && viewerId === subjectId) return null

  const existing = await client.profileView.findUnique({
    where: { subjectId_visitorKey_source: { subjectId, visitorKey, source } },
    select: { id: true },
  })
  if (existing) return null

  try {
    const view = await client.profileView.create({
      data: { subjectId, viewerId, visitorKey, source },
    })
    await client.profile.updateMany({ where: { userId: subjectId }, data: { profileViewCount: { increment: 1 } } })
    return view
  } catch (error) {
    // A concurrent request won the unique constraint: that is the dedupe
    // working, not a failure.
    if (isUniqueViolation(error)) return null
    throw error
  }
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === 'P2002'
}

// ---------------------------------------------------------------------------
// Ranges
// ---------------------------------------------------------------------------

export const ANALYTICS_RANGES = ['today', '7d', '30d', '90d', 'lifetime'] as const
export type AnalyticsRange = (typeof ANALYTICS_RANGES)[number]

export interface ResolvedRange {
  range: AnalyticsRange
  /** Null for `lifetime` — meaning "no lower bound", not "the epoch". */
  from: Date | null
  to: Date
}

export function startOfUtcDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
}

/** Pure range arithmetic, in UTC, so a dashboard and a rollup agree. */
export function resolveRange(range: AnalyticsRange, now: Date = new Date()): ResolvedRange {
  switch (range) {
    case 'today':
      return { range, from: startOfUtcDay(now), to: now }
    case '7d':
      return { range, from: new Date(now.getTime() - 7 * 86_400_000), to: now }
    case '30d':
      return { range, from: new Date(now.getTime() - 30 * 86_400_000), to: now }
    case '90d':
      return { range, from: new Date(now.getTime() - 90 * 86_400_000), to: now }
    case 'lifetime':
      return { range, from: null, to: now }
  }
}

function since(from: Date | null, to: Date): { gte?: Date; lte: Date } {
  return from ? { gte: from, lte: to } : { lte: to }
}

/** Orders whose money is real: paid and not reversed. */
const EARNED_ORDER_STATUSES: OrderStatus[] = ['PAID', 'PROCESSING', 'DELIVERED', 'COMPLETED']

// ---------------------------------------------------------------------------
// Daily rollups
// ---------------------------------------------------------------------------

export const DAILY_STAT_METRICS = [
  'PROFILE_VIEWS',
  'TRACK_PLAYS',
  'UNIQUE_LISTENERS',
  'TRACK_SAVES',
  'FOLLOWERS_GAINED',
  'MESSAGES_RECEIVED',
  'ENQUIRIES',
  'PROJECT_REQUESTS',
  'LICENCES_SOLD',
  'ORDERS',
] as const

export type DailyStatMetric = (typeof DAILY_STAT_METRICS)[number] | `REVENUE_NET_${string}`

/**
 * Revenue is stored one metric per currency rather than as a single summed
 * number. DailyStat has no currency column, and adding cents of different
 * currencies together would produce a total that means nothing.
 */
export function revenueMetric(currency: string): DailyStatMetric {
  return `REVENUE_NET_${currency.toUpperCase()}`
}

export interface DailyStatRow {
  userId: string
  metric: DailyStatMetric
  value: number
  valueMinor: number
}

export type DailyStatAccumulator = Map<string, Map<DailyStatMetric, { value: number; valueMinor: number }>>

function bump(
  acc: DailyStatAccumulator,
  userId: string,
  metric: DailyStatMetric,
  value = 0,
  valueMinor = 0,
): void {
  let metrics = acc.get(userId)
  if (!metrics) {
    metrics = new Map()
    acc.set(userId, metrics)
  }
  const current = metrics.get(metric) ?? { value: 0, valueMinor: 0 }
  metrics.set(metric, { value: current.value + value, valueMinor: current.valueMinor + valueMinor })
}

/**
 * Flatten the accumulator into rows, sorted so two runs over identical input
 * produce byte-identical output — which is what makes the rollup diffable and
 * the idempotency test meaningful.
 */
export function buildDailyStatRows(acc: DailyStatAccumulator): DailyStatRow[] {
  const rows: DailyStatRow[] = []
  for (const [userId, metrics] of acc) {
    for (const [metric, totals] of metrics) {
      rows.push({ userId, metric, value: totals.value, valueMinor: totals.valueMinor })
    }
  }
  rows.sort((a, b) => (a.userId === b.userId ? a.metric.localeCompare(b.metric) : a.userId.localeCompare(b.userId)))
  return rows
}

/**
 * Collect one UTC day of activity into per-user metric totals.
 *
 * Reads the source tables rather than AnalyticsEvent, because the events table
 * is best-effort telemetry while orders, plays and follows are the system of
 * record — a rollup built on telemetry would quietly disagree with the ledger.
 */
export async function collectDailyStats(day: Date, client: DbClient = db): Promise<DailyStatRow[]> {
  const dayStart = startOfUtcDay(day)
  const dayEnd = new Date(dayStart.getTime() + 86_400_000)
  const window = { gte: dayStart, lt: dayEnd }
  const acc: DailyStatAccumulator = new Map()

  const [views, playRows, listenerRows, saveRows, follows, projects, licences, sales, messages, conversations] =
    await Promise.all([
      client.profileView.groupBy({ by: ['subjectId'], where: { createdAt: window }, _count: { _all: true } }),
      client.play.groupBy({
        by: ['trackId'],
        where: { createdAt: window, isEligible: true },
        _count: { _all: true },
      }),
      client.play.groupBy({
        by: ['trackId', 'listenerKey'],
        where: { createdAt: window, isEligible: true },
      }),
      client.savedTrack.groupBy({ by: ['trackId'], where: { createdAt: window }, _count: { _all: true } }),
      client.follow.groupBy({ by: ['followingId'], where: { createdAt: window }, _count: { _all: true } }),
      client.project.groupBy({ by: ['providerId'], where: { createdAt: window }, _count: { _all: true } }),
      client.licence.groupBy({ by: ['issuerId'], where: { issuedAt: window }, _count: { _all: true } }),
      client.orderItem.groupBy({
        by: ['sellerId', 'currency'],
        where: { order: { status: { in: EARNED_ORDER_STATUSES }, paidAt: window } },
        _count: { _all: true },
        _sum: { sellerNetMinor: true },
      }),
      client.message.findMany({
        where: { createdAt: window, deletedAt: null },
        select: { senderId: true, conversation: { select: { members: { select: { userId: true } } } } },
      }),
      client.conversation.findMany({
        where: { createdAt: window },
        select: {
          members: { select: { userId: true } },
          messages: { orderBy: { createdAt: 'asc' }, take: 1, select: { senderId: true } },
        },
      }),
    ])

  for (const row of views) bump(acc, row.subjectId, 'PROFILE_VIEWS', row._count._all)
  for (const row of follows) bump(acc, row.followingId, 'FOLLOWERS_GAINED', row._count._all)
  for (const row of projects) bump(acc, row.providerId, 'PROJECT_REQUESTS', row._count._all)
  for (const row of licences) bump(acc, row.issuerId, 'LICENCES_SOLD', row._count._all)
  for (const row of sales) {
    bump(acc, row.sellerId, 'ORDERS', row._count._all)
    bump(acc, row.sellerId, revenueMetric(row.currency), 0, row._sum.sellerNetMinor ?? 0)
  }

  // Track-scoped counts are attributed to the producer who owns the track.
  const trackIds = new Set<string>([
    ...playRows.map((row) => row.trackId),
    ...listenerRows.map((row) => row.trackId),
    ...saveRows.map((row) => row.trackId),
  ])
  const producerByTrack = await trackOwners(trackIds, client)

  for (const row of playRows) {
    const producerId = producerByTrack.get(row.trackId)
    if (producerId) bump(acc, producerId, 'TRACK_PLAYS', row._count._all)
  }
  for (const row of saveRows) {
    const producerId = producerByTrack.get(row.trackId)
    if (producerId) bump(acc, producerId, 'TRACK_SAVES', row._count._all)
  }

  // A listener who played three tracks by one producer is one unique listener.
  const listenersByProducer = new Map<string, Set<string>>()
  for (const row of listenerRows) {
    const producerId = producerByTrack.get(row.trackId)
    if (!producerId) continue
    const set = listenersByProducer.get(producerId) ?? new Set<string>()
    set.add(row.listenerKey)
    listenersByProducer.set(producerId, set)
  }
  for (const [producerId, listeners] of listenersByProducer) {
    bump(acc, producerId, 'UNIQUE_LISTENERS', listeners.size)
  }

  for (const message of messages) {
    for (const member of message.conversation.members) {
      if (member.userId !== message.senderId) bump(acc, member.userId, 'MESSAGES_RECEIVED', 1)
    }
  }

  // An enquiry is a thread someone else opened with you, counted once.
  for (const conversation of conversations) {
    const initiatorId = conversation.messages[0]?.senderId
    if (!initiatorId) continue
    for (const member of conversation.members) {
      if (member.userId !== initiatorId) bump(acc, member.userId, 'ENQUIRIES', 1)
    }
  }

  return buildDailyStatRows(acc)
}

async function trackOwners(trackIds: Set<string>, client: DbClient): Promise<Map<string, string>> {
  if (trackIds.size === 0) return new Map()
  const tracks = await client.track.findMany({
    where: { id: { in: [...trackIds] } },
    select: { id: true, producerId: true },
  })
  return new Map(tracks.map((track) => [track.id, track.producerId]))
}

/**
 * Write rollup rows for a day.
 *
 * Each row is an absolute total, written with an upsert keyed on
 * (userId, day, metric) that *sets* rather than increments. That is what makes
 * a re-run safe: replaying the same day produces the same rows, and replaying a
 * day whose source data has since changed corrects it instead of doubling it.
 */
export async function writeDailyStats(
  day: Date,
  rows: DailyStatRow[],
  client: DbClient = db,
): Promise<number> {
  const dayStart = startOfUtcDay(day)
  for (const row of rows) {
    await client.dailyStat.upsert({
      where: { userId_day_metric: { userId: row.userId, day: dayStart, metric: row.metric } },
      create: { userId: row.userId, day: dayStart, metric: row.metric, value: row.value, valueMinor: row.valueMinor },
      update: { value: row.value, valueMinor: row.valueMinor },
    })
  }
  return rows.length
}

export interface AggregationResult {
  day: Date
  rowsWritten: number
  usersAffected: number
}

/** Roll one UTC day of raw activity into DailyStat. Safe to re-run. */
export async function aggregateDailyStats(day: Date, client: DbClient = db): Promise<AggregationResult> {
  const dayStart = startOfUtcDay(day)
  const rows = await collectDailyStats(dayStart, client)
  const rowsWritten = await writeDailyStats(dayStart, rows, client)
  return { day: dayStart, rowsWritten, usersAffected: new Set(rows.map((row) => row.userId)).size }
}

// ---------------------------------------------------------------------------
// Producer dashboard
// ---------------------------------------------------------------------------

/**
 * A producer reads only their own analytics; staff may read anyone's. This is
 * re-checked here even when a route already checked it, because a service is
 * the last place that can still refuse.
 */
function assertCanReadAnalytics(actor: SessionUser | null, producerId: string): void {
  if (!actor) throw unauthenticated()
  if (actor.id !== producerId && actor.staffRole === null) {
    throw forbidden('You can only view your own analytics.')
  }
}

export interface RevenueTotals {
  currency: string
  grossMinor: number
  netMinor: number
  orderItems: number
  averageOrderValueMinor: number
}

export interface TopTrackStat {
  trackId: string
  title: string
  slug: string
  plays: number
  uniqueListeners: number
  saves: number
  licencesSold: number
}

export interface TopGenreStat {
  genre: string
  plays: number
  tracks: number
}

export interface ProducerAnalytics {
  producerId: string
  range: AnalyticsRange
  from: Date | null
  to: Date
  profileViews: number
  trackPlays: number
  uniqueListeners: number
  trackSaves: number
  followersGained: number
  messagesReceived: number
  enquiries: number
  projectRequests: number
  /** Null when there were no enquiries: a rate needs a denominator. */
  enquiryToProjectRate: number | null
  licencesSold: number
  uniqueCustomers: number
  repeatCustomers: number
  revenue: RevenueTotals[]
  topTracks: TopTrackStat[]
  topGenres: TopGenreStat[]
}

export async function getProducerAnalytics(
  actor: SessionUser | null,
  producerId: string,
  range: AnalyticsRange = '30d',
  client: DbClient = db,
  now: Date = new Date(),
): Promise<ProducerAnalytics> {
  assertCanReadAnalytics(actor, producerId)
  const { from, to } = resolveRange(range, now)
  const period = since(from, to)

  const [
    profileViews,
    trackPlays,
    uniqueListenerRows,
    trackSaves,
    followersGained,
    messagesReceived,
    enquiries,
    projectRequests,
    licencesSold,
    buyerRows,
    revenue,
    topTracks,
    topGenres,
  ] = await Promise.all([
    client.profileView.count({ where: { subjectId: producerId, createdAt: period } }),
    client.play.count({ where: { isEligible: true, createdAt: period, track: { producerId } } }),
    client.play.groupBy({
      by: ['listenerKey'],
      where: { isEligible: true, createdAt: period, track: { producerId } },
    }),
    client.savedTrack.count({ where: { createdAt: period, track: { producerId } } }),
    client.follow.count({ where: { followingId: producerId, createdAt: period } }),
    client.message.count({
      where: {
        createdAt: period,
        deletedAt: null,
        senderId: { not: producerId },
        conversation: { members: { some: { userId: producerId } } },
      },
    }),
    client.conversation.count({
      where: {
        createdAt: period,
        members: { some: { userId: producerId } },
        messages: { some: { senderId: { not: producerId } } },
      },
    }),
    client.project.count({ where: { providerId: producerId, createdAt: period } }),
    client.licence.count({ where: { issuerId: producerId, issuedAt: period } }),
    client.order.groupBy({
      by: ['buyerId'],
      where: {
        status: { in: EARNED_ORDER_STATUSES },
        paidAt: period,
        items: { some: { sellerId: producerId } },
      },
      _count: { _all: true },
    }),
    getRevenue(producerId, period, client),
    getTopTracks(producerId, period, client),
    getTopGenres(producerId, period, client),
  ])

  return {
    producerId,
    range,
    from,
    to,
    profileViews,
    trackPlays,
    uniqueListeners: uniqueListenerRows.length,
    trackSaves,
    followersGained,
    messagesReceived,
    enquiries,
    projectRequests,
    enquiryToProjectRate: enquiries > 0 ? projectRequests / enquiries : null,
    licencesSold,
    uniqueCustomers: buyerRows.length,
    repeatCustomers: buyerRows.filter((row) => row._count._all > 1).length,
    revenue,
    topTracks,
    topGenres,
  }
}

async function getRevenue(
  producerId: string,
  period: { gte?: Date; lte: Date },
  client: DbClient,
): Promise<RevenueTotals[]> {
  const rows = await client.orderItem.groupBy({
    by: ['currency'],
    where: { sellerId: producerId, order: { status: { in: EARNED_ORDER_STATUSES }, paidAt: period } },
    _count: { _all: true },
    _sum: { totalMinor: true, sellerNetMinor: true },
  })

  return rows.map((row) => {
    const grossMinor = row._sum.totalMinor ?? 0
    return {
      currency: row.currency,
      grossMinor,
      netMinor: row._sum.sellerNetMinor ?? 0,
      orderItems: row._count._all,
      averageOrderValueMinor: row._count._all > 0 ? Math.round(grossMinor / row._count._all) : 0,
    }
  })
}

const TOP_TRACK_LIMIT = 10

async function getTopTracks(
  producerId: string,
  period: { gte?: Date; lte: Date },
  client: DbClient,
): Promise<TopTrackStat[]> {
  const playRows = await client.play.groupBy({
    by: ['trackId'],
    where: { isEligible: true, createdAt: period, track: { producerId } },
    _count: { _all: true },
    orderBy: { _count: { trackId: 'desc' } },
    take: TOP_TRACK_LIMIT,
  })
  if (playRows.length === 0) return []

  const trackIds = playRows.map((row) => row.trackId)
  const [tracks, listenerRows, saveRows, licenceRows] = await Promise.all([
    client.track.findMany({ where: { id: { in: trackIds } }, select: { id: true, title: true, slug: true } }),
    client.play.groupBy({
      by: ['trackId', 'listenerKey'],
      where: { isEligible: true, createdAt: period, trackId: { in: trackIds } },
    }),
    client.savedTrack.groupBy({
      by: ['trackId'],
      where: { createdAt: period, trackId: { in: trackIds } },
      _count: { _all: true },
    }),
    client.licence.groupBy({
      by: ['trackId'],
      where: { issuedAt: period, trackId: { in: trackIds } },
      _count: { _all: true },
    }),
  ])

  const titleById = new Map(tracks.map((track) => [track.id, track]))
  const listeners = new Map<string, Set<string>>()
  for (const row of listenerRows) {
    const set = listeners.get(row.trackId) ?? new Set<string>()
    set.add(row.listenerKey)
    listeners.set(row.trackId, set)
  }
  const savesById = new Map(saveRows.map((row) => [row.trackId, row._count._all]))
  const licencesById = new Map(licenceRows.map((row) => [row.trackId, row._count._all]))

  return playRows.flatMap((row) => {
    const track = titleById.get(row.trackId)
    if (!track) return []
    return [
      {
        trackId: row.trackId,
        title: track.title,
        slug: track.slug,
        plays: row._count._all,
        uniqueListeners: listeners.get(row.trackId)?.size ?? 0,
        saves: savesById.get(row.trackId) ?? 0,
        licencesSold: licencesById.get(row.trackId) ?? 0,
      },
    ]
  })
}

const TOP_GENRE_LIMIT = 5

async function getTopGenres(
  producerId: string,
  period: { gte?: Date; lte: Date },
  client: DbClient,
): Promise<TopGenreStat[]> {
  const playRows = await client.play.groupBy({
    by: ['trackId'],
    where: { isEligible: true, createdAt: period, track: { producerId } },
    _count: { _all: true },
  })
  if (playRows.length === 0) return []

  const tracks = await client.track.findMany({
    where: { id: { in: playRows.map((row) => row.trackId) } },
    select: { id: true, genre: true },
  })
  const genreByTrack = new Map(tracks.map((track) => [track.id, track.genre]))

  const totals = new Map<string, { plays: number; tracks: Set<string> }>()
  for (const row of playRows) {
    const genre = genreByTrack.get(row.trackId)
    if (!genre) continue
    const entry = totals.get(genre) ?? { plays: 0, tracks: new Set<string>() }
    entry.plays += row._count._all
    entry.tracks.add(row.trackId)
    totals.set(genre, entry)
  }

  return [...totals.entries()]
    .map(([genre, entry]) => ({ genre, plays: entry.plays, tracks: entry.tracks.size }))
    .sort((a, b) => b.plays - a.plays)
    .slice(0, TOP_GENRE_LIMIT)
}

export interface DailySeriesPoint {
  day: Date
  value: number
  valueMinor: number
}

/**
 * The pre-aggregated series behind a dashboard chart. Days with no activity are
 * absent rather than zero-filled — the caller knows the range and can decide
 * whether a gap means "zero" or "not yet aggregated".
 */
export async function getDailySeries(
  actor: SessionUser | null,
  producerId: string,
  metric: DailyStatMetric,
  range: AnalyticsRange = '30d',
  client: DbClient = db,
  now: Date = new Date(),
): Promise<DailySeriesPoint[]> {
  assertCanReadAnalytics(actor, producerId)
  const { from, to } = resolveRange(range, now)

  const rows = await client.dailyStat.findMany({
    where: {
      userId: producerId,
      metric,
      day: from ? { gte: startOfUtcDay(from), lte: to } : { lte: to },
    },
    orderBy: { day: 'asc' },
    select: { day: true, value: true, valueMinor: true },
  })
  return rows
}
