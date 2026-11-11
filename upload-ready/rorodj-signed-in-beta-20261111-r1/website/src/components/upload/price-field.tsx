'use client'

import { Input } from '@/components/ui'
import type { Currency } from '@/lib/money'

/**
 * The single place a typed price becomes an integer.
 *
 * Producers type whole currency units ("29.99") because that is how they think
 * about a price. Every API in RORO takes integer minor units. That conversion
 * happens exactly once, here, by parsing the digits either side of the decimal
 * separator as integers — not by multiplying a float by 100, which turns 29.99
 * into 2998.9999999999995 and then, after rounding, into a price nobody typed.
 *
 * Nothing else in the browser does arithmetic on money. Totals, fees and
 * discounts are the server's to compute.
 */

const MINOR_UNIT_DIGITS: Record<Currency, number> = { EUR: 2, USD: 2, GBP: 2 }

export interface ParsedPrice {
  minor: number | null
  /** Populated when the text is not a price the server would accept. */
  error: string | null
}

export function parsePriceToMinor(raw: string, currency: Currency): ParsedPrice {
  const text = raw.trim().replace(/\s/g, '').replace(',', '.')
  if (text.length === 0) return { minor: null, error: null }

  const digits = MINOR_UNIT_DIGITS[currency] ?? 2
  const match = /^(\d{1,7})(?:\.(\d{1,6}))?$/.exec(text)
  if (!match) {
    return { minor: null, error: 'Enter a price as digits, for example 29.99.' }
  }

  const whole = match[1] ?? '0'
  const fraction = match[2] ?? ''
  if (fraction.length > digits) {
    return {
      minor: null,
      error: `${currency} prices have at most ${digits} decimal places.`,
    }
  }

  // Integer arithmetic end to end: the fraction is right-padded to the currency's
  // width and both halves are parsed as whole numbers.
  const padded = fraction.padEnd(digits, '0')
  const minor = Number.parseInt(whole, 10) * 10 ** digits + Number.parseInt(padded || '0', 10)
  if (!Number.isSafeInteger(minor)) {
    return { minor: null, error: 'That price is too large.' }
  }
  return { minor, error: null }
}

export function PriceField({
  value,
  currency,
  onChange,
  invalid,
  disabled,
  id,
  describedBy,
}: {
  value: string
  currency: Currency
  onChange: (next: string) => void
  invalid?: boolean
  disabled?: boolean
  id?: string
  describedBy?: string
}) {
  return (
    <Input
      id={id}
      inputMode="decimal"
      autoComplete="off"
      placeholder="0.00"
      value={value}
      disabled={disabled}
      invalid={invalid}
      aria-describedby={describedBy}
      onChange={(event) => onChange(event.target.value)}
      leadingIcon={
        <span className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
          {currency}
        </span>
      }
    />
  )
}
