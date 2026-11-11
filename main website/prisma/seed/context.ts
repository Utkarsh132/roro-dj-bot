/**
 * Shared scaffolding for the Roro demo seed stages.
 *
 * Every stage imports its clock and its hashing from here so the whole dataset
 * derives from one fixed instant and one canonicalisation rule. Nothing in the
 * seed may call `Date.now()`, `new Date()` without an argument, or
 * `Math.random()` — a re-seed has to produce byte-identical content, otherwise
 * the hash chain in `rights.ts` would churn on every run.
 */

import { createHash } from 'node:crypto'
import type { PrismaClient } from '../../src/generated/prisma'

export type Db = PrismaClient

/**
 * The seed's "now". Shared with prisma/seed.ts so the pre-existing stages and
 * the commercial stages sit on the same timeline.
 */
export const BASE_DATE = new Date('2026-08-12T12:00:00.000Z')

export const PLATFORM_FEE_BPS = Number.parseInt(process.env.PLATFORM_FEE_BPS ?? '750', 10)

/** Fictional-data marker reused by the commercial stages. */
export const DEMO_MARKER = 'Demo data — fictional account created by the Roro seed.'

export function daysAgo(days: number): Date {
  return new Date(BASE_DATE.getTime() - days * 86_400_000)
}

export function hoursAgo(hours: number): Date {
  return new Date(BASE_DATE.getTime() - hours * 3_600_000)
}

export function minutesAgo(minutes: number): Date {
  return new Date(BASE_DATE.getTime() - minutes * 60_000)
}

/** A date in the future relative to BASE_DATE — used for offer expiry. */
export function daysAhead(days: number): Date {
  return new Date(BASE_DATE.getTime() + days * 86_400_000)
}

/** Shift a known instant by whole hours; keeps derived timelines ordered. */
export function plusHours(from: Date, hours: number): Date {
  return new Date(from.getTime() + hours * 3_600_000)
}

export function plusDays(from: Date, days: number): Date {
  return new Date(from.getTime() + days * 86_400_000)
}

/** Add whole months without drifting across a month boundary unexpectedly. */
export function plusMonths(from: Date, months: number): Date {
  const next = new Date(from.getTime())
  next.setUTCMonth(next.getUTCMonth() + months)
  return next
}

/** UTC midnight for a `@db.Date` column. */
export function startOfUtcDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
}

/** `YYYY-MM-DD`, the bucket key for daily rollups. */
export function dayKey(date: Date): string {
  return date.toISOString().slice(0, 10)
}

/** Whole days between a date and BASE_DATE, rounded down. Negative for future. */
export function daysBefore(date: Date): number {
  return Math.floor((BASE_DATE.getTime() - date.getTime()) / 86_400_000)
}

/** `PREFIX-2026-000123`. Human-readable and stable across re-seeds. */
export function docNumber(prefix: string, index: number, width = 4): string {
  return `${prefix}-2026-${String(index).padStart(width, '0')}`
}

// ---------------------------------------------------------------------------
// Canonical JSON + hashing
// ---------------------------------------------------------------------------

/**
 * Deterministic JSON: object keys sorted, `undefined` dropped, dates rendered
 * as ISO strings. Two structurally equal payloads always serialise to the same
 * bytes, which is what makes `contentHash` reproducible and the rights chain
 * verifiable by anyone holding the payload.
 */
export function canonicalJson(value: unknown): string {
  if (value === undefined) return 'null'
  if (value === null) return 'null'
  if (value instanceof Date) return JSON.stringify(value.toISOString())
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entryValue]) => entryValue !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries
      .map(([key, entryValue]) => `${JSON.stringify(key)}:${canonicalJson(entryValue)}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex')
}

// ---------------------------------------------------------------------------
// Shared types
// ---------------------------------------------------------------------------

export interface SeededUser {
  id: string
  handle: string
  displayName: string
}

/** VAT rates matching the TaxRule rows created by seedPlatformConfig. */
const VAT_BPS_BY_COUNTRY: Record<string, number> = {
  DE: 1900,
  GB: 2000,
  NL: 2100,
  FR: 2000,
  IE: 2300,
}

export function vatBpsFor(countryCode: string | undefined): number {
  return VAT_BPS_BY_COUNTRY[countryCode ?? ''] ?? 0
}

/** Fails loudly rather than seeding data that quietly violates an invariant. */
export function assertInvariant(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`Seed invariant violated: ${message}`)
  }
}
