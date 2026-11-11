/**
 * Money handling.
 *
 * All amounts are integer minor units (cents) paired with an ISO-4217 code.
 * Nothing in Roro ever represents money as a float, and every rounding step is
 * explicit — pricing bugs are contract bugs.
 */

export type Currency = 'EUR' | 'USD' | 'GBP'

export const SUPPORTED_CURRENCIES: readonly Currency[] = ['EUR', 'USD', 'GBP']

const MINOR_UNIT_EXPONENT: Record<Currency, number> = { EUR: 2, USD: 2, GBP: 2 }

export interface Money {
  amountMinor: number
  currency: Currency
}

export function isCurrency(value: string): value is Currency {
  return (SUPPORTED_CURRENCIES as readonly string[]).includes(value)
}

export function money(amountMinor: number, currency: Currency = 'EUR'): Money {
  if (!Number.isInteger(amountMinor)) {
    throw new TypeError(`Money must be an integer number of minor units, got ${amountMinor}`)
  }
  return { amountMinor, currency }
}

function assertSameCurrency(a: Money, b: Money): void {
  if (a.currency !== b.currency) {
    throw new TypeError(`Cannot combine ${a.currency} with ${b.currency}`)
  }
}

export function add(a: Money, b: Money): Money {
  assertSameCurrency(a, b)
  return money(a.amountMinor + b.amountMinor, a.currency)
}

export function subtract(a: Money, b: Money): Money {
  assertSameCurrency(a, b)
  return money(a.amountMinor - b.amountMinor, a.currency)
}

export function multiply(a: Money, quantity: number): Money {
  if (!Number.isInteger(quantity)) {
    throw new TypeError(`Quantity must be an integer, got ${quantity}`)
  }
  return money(a.amountMinor * quantity, a.currency)
}

export function sum(items: Money[], currency: Currency = 'EUR'): Money {
  return items.reduce((acc, item) => add(acc, item), money(0, currency))
}

/**
 * Apply a basis-point rate, rounding half away from zero.
 *
 * Basis points keep percentages exact in integer arithmetic: 7.5% is 750 bps,
 * never 0.075.
 */
export function applyBps(amountMinor: number, bps: number): number {
  const product = amountMinor * bps
  const sign = product < 0 ? -1 : 1
  return sign * Math.round(Math.abs(product) / 10_000)
}

export interface FeeSplit {
  grossMinor: number
  platformFeeMinor: number
  netMinor: number
}

/** Split a gross amount into platform fee and seller net. Always reconciles. */
export function splitPlatformFee(grossMinor: number, feeBps: number): FeeSplit {
  const platformFeeMinor = applyBps(grossMinor, feeBps)
  return {
    grossMinor,
    platformFeeMinor,
    netMinor: grossMinor - platformFeeMinor,
  }
}

/** Tax computed on a tax-exclusive subtotal. */
export function taxOn(subtotalMinor: number, rateBps: number): number {
  return applyBps(subtotalMinor, rateBps)
}

export interface DiscountInput {
  subtotalMinor: number
  percentOff?: number | null
  amountOffMinor?: number | null
  minSubtotalMinor?: number
}

/**
 * Resolve a discount. Percentage and fixed amounts are both supported; the
 * result is clamped so a discount can never exceed the subtotal or go negative.
 */
export function computeDiscount({
  subtotalMinor,
  percentOff,
  amountOffMinor,
  minSubtotalMinor = 0,
}: DiscountInput): number {
  if (subtotalMinor < minSubtotalMinor) return 0

  let discount = 0
  if (percentOff && percentOff > 0) {
    discount += applyBps(subtotalMinor, Math.min(percentOff, 100) * 100)
  }
  if (amountOffMinor && amountOffMinor > 0) {
    discount += amountOffMinor
  }
  return Math.max(0, Math.min(discount, subtotalMinor))
}

export interface OrderTotalsInput {
  lineTotalsMinor: number[]
  discountMinor?: number
  taxRateBps?: number
  platformFeeBps: number
  currency: Currency
}

export interface OrderTotals {
  subtotalMinor: number
  discountMinor: number
  taxableMinor: number
  taxMinor: number
  totalMinor: number
  platformFeeMinor: number
  currency: Currency
}

/**
 * The single place order money is computed. Checkout, cart preview and tests all
 * call this so a displayed total can never disagree with a charged total.
 */
export function computeOrderTotals({
  lineTotalsMinor,
  discountMinor = 0,
  taxRateBps = 0,
  platformFeeBps,
  currency,
}: OrderTotalsInput): OrderTotals {
  const subtotalMinor = lineTotalsMinor.reduce((acc, n) => acc + n, 0)
  const clampedDiscount = Math.max(0, Math.min(discountMinor, subtotalMinor))
  const taxableMinor = subtotalMinor - clampedDiscount
  const taxMinor = taxOn(taxableMinor, taxRateBps)
  const totalMinor = taxableMinor + taxMinor
  // The platform fee is taken on the goods value, not on tax collected.
  const platformFeeMinor = applyBps(taxableMinor, platformFeeBps)

  return {
    subtotalMinor,
    discountMinor: clampedDiscount,
    taxableMinor,
    taxMinor,
    totalMinor,
    platformFeeMinor,
    currency,
  }
}

/**
 * Distribute an amount across weights in basis points without losing or
 * inventing minor units. Remainders go to the largest shares first.
 */
export function allocateByBps(amountMinor: number, weightsBps: number[]): number[] {
  const totalBps = weightsBps.reduce((a, b) => a + b, 0)
  if (totalBps <= 0) return weightsBps.map(() => 0)

  const raw = weightsBps.map((bps) => (amountMinor * bps) / totalBps)
  const floored = raw.map((n) => Math.floor(n))
  let remainder = amountMinor - floored.reduce((a, b) => a + b, 0)

  const order = raw
    .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((a, b) => b.fraction - a.fraction)

  for (const { index } of order) {
    if (remainder <= 0) break
    floored[index] += 1
    remainder -= 1
  }
  return floored
}

export function formatMoney(
  amountMinor: number,
  currency: Currency = 'EUR',
  locale = 'en-DE',
): string {
  const exponent = MINOR_UNIT_EXPONENT[currency] ?? 2
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: exponent,
    maximumFractionDigits: exponent,
  }).format(amountMinor / 10 ** exponent)
}

/** Compact form for cards and badges: "€39" rather than "€39.00". */
export function formatMoneyCompact(amountMinor: number, currency: Currency = 'EUR', locale = 'en-DE'): string {
  const exponent = MINOR_UNIT_EXPONENT[currency] ?? 2
  const value = amountMinor / 10 ** exponent
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: Number.isInteger(value) ? 0 : exponent,
    maximumFractionDigits: exponent,
  }).format(value)
}
