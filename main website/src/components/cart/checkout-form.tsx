'use client'

import { useState } from 'react'
import Link from 'next/link'
import { CheckCircle2, FlaskConical } from 'lucide-react'
import { Button, Input, Price, Select } from '@/components/ui'
import type { Currency } from '@/lib/money'
import { errorMessage, sendJson } from './cart-client'

/**
 * The shape `POST /api/checkout` returns. Dates arrive as strings over JSON,
 * and are not rendered here, so they are typed as `unknown`-free strings only
 * where they are actually read.
 */
interface CheckoutResponse {
  order: { id: string; number: string; status: string; billingName: string | null }
  items: Array<{
    id: string
    titleSnapshot: string
    quantity: number
    totalMinor: number
    currency: string
  }>
  payment: { id: string; status: string; provider: string; amountMinor: number; currency: string }
  totals: {
    subtotalMinor: number
    discountMinor: number
    taxMinor: number
    totalMinor: number
    currency: Currency
  }
  taxRequiresManualReview: boolean
}

interface CheckoutFormProps {
  defaultBillingName: string
  defaultCountry: string | null
  /** False when the cart is empty or holds a line that cannot be bought. */
  canPlaceOrder: boolean
  blockedReason?: string
}

// Kept to the countries the tax assessment has rules for, so the preview on the
// summary and the assessment at checkout agree.
const COUNTRIES = [
  { value: '', label: 'Select a country' },
  { value: 'DE', label: 'Germany' },
  { value: 'NL', label: 'Netherlands' },
  { value: 'FR', label: 'France' },
  { value: 'ES', label: 'Spain' },
  { value: 'IT', label: 'Italy' },
  { value: 'IE', label: 'Ireland' },
  { value: 'GB', label: 'United Kingdom' },
  { value: 'US', label: 'United States' },
  { value: 'CA', label: 'Canada' },
  { value: 'AU', label: 'Australia' },
]

export function CheckoutForm({
  defaultBillingName,
  defaultCountry,
  canPlaceOrder,
  blockedReason,
}: CheckoutFormProps) {
  const [billingName, setBillingName] = useState(defaultBillingName)
  const [country, setCountry] = useState(defaultCountry ?? '')
  const [isPlacing, setIsPlacing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<CheckoutResponse | null>(null)

  if (result) return <OrderConfirmation result={result} />

  async function placeOrder() {
    setIsPlacing(true)
    setError(null)
    try {
      const response = await sendJson<CheckoutResponse>('/api/checkout', 'POST', {
        billingName: billingName.trim() || null,
        billingCountry: country || null,
      })
      setResult(response)
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setIsPlacing(false)
    }
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        void placeOrder()
      }}
    >
      <div className="flex flex-col gap-1.5">
        <label htmlFor="billing-name" className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
          Billing name
        </label>
        <Input
          id="billing-name"
          name="billingName"
          autoComplete="name"
          placeholder="Name on the invoice"
          value={billingName}
          onChange={(event) => setBillingName(event.target.value)}
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor="billing-country" className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
          Billing country
        </label>
        <Select
          id="billing-country"
          name="billingCountry"
          options={COUNTRIES}
          value={country}
          onChange={(event) => setCountry(event.target.value)}
        />
        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
          The tax on this order is assessed from this country by the server when the order is
          placed.
        </p>
      </div>

      <SimulatedPaymentNotice />

      {error ? (
        <p
          role="alert"
          className="rounded-[var(--radius-control)] border px-3 py-2 text-sm"
          style={{ borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
        >
          {error}
        </p>
      ) : null}

      <Button type="submit" size="lg" fullWidth isLoading={isPlacing} disabled={!canPlaceOrder}>
        Place order (simulated)
      </Button>

      {!canPlaceOrder && blockedReason ? (
        <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
          {blockedReason}
        </p>
      ) : null}
    </form>
  )
}

function SimulatedPaymentNotice() {
  return (
    <div
      className="flex items-start gap-2 rounded-[var(--radius-control)] border px-3 py-2.5"
      style={{ borderColor: 'var(--border-strong)', backgroundColor: 'var(--surface-inset)' }}
    >
      <FlaskConical aria-hidden="true" className="mt-0.5 size-4 shrink-0" style={{ color: 'var(--secondary)' }} />
      <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
        <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
          Secure checkout — no card details are stored.
        </span>{' '}
        No card is collected and no money moves. Placing the order records it against a simulated
        payment provider so the rest of the flow — licences, invoices, downloads — can be explored.
      </p>
    </div>
  )
}

function OrderConfirmation({ result }: { result: CheckoutResponse }) {
  const { order, items, totals } = result
  const currency = totals.currency

  return (
    <div
      className="flex flex-col gap-4 rounded-[var(--radius-card)] border p-5"
      style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
    >
      <div className="flex items-start gap-3">
        <CheckCircle2 aria-hidden="true" className="mt-0.5 size-6 shrink-0" style={{ color: 'var(--accent)' }} />
        <div className="min-w-0">
          <h2 className="text-lg font-semibold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            Order placed
          </h2>
          <p className="mt-0.5 text-sm break-words" style={{ color: 'var(--text-secondary)' }}>
            Order number{' '}
            <span className="font-semibold tabular-nums" style={{ color: 'var(--text-primary)' }}>
              {order.number}
            </span>
          </p>
        </div>
      </div>

      <ul className="flex flex-col gap-2">
        {items.map((item) => (
          <li
            key={item.id}
            className="flex items-start justify-between gap-3 rounded-[var(--radius-control)] border p-3"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <span className="min-w-0 text-sm break-words" style={{ color: 'var(--text-primary)' }}>
              {item.titleSnapshot}
              {item.quantity > 1 ? (
                <span style={{ color: 'var(--text-muted)' }}> × {item.quantity}</span>
              ) : null}
            </span>
            <Price amountMinor={item.totalMinor} currency={currency} size="sm" freeLabel={null} />
          </li>
        ))}
      </ul>

      <div className="flex items-center justify-between border-t pt-3" style={{ borderColor: 'var(--border-subtle)' }}>
        <span className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
          Charged (simulated)
        </span>
        <Price amountMinor={totals.totalMinor} currency={currency} size="lg" tone="accent" freeLabel={null} />
      </div>

      <SimulatedPaymentNotice />

      {result.taxRequiresManualReview ? (
        <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
          The tax treatment on this order needs a manual review before the invoice is final.
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Link
          href="/app/library"
          className="inline-flex h-10 items-center rounded-[var(--radius-control)] border px-4 text-sm font-semibold"
          style={{ borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
        >
          Go to your library
        </Link>
        <Link
          href="/beats"
          className="inline-flex h-10 items-center rounded-[var(--radius-control)] px-4 text-sm font-semibold"
          style={{ color: 'var(--accent)' }}
        >
          Keep browsing beats
        </Link>
      </div>
    </div>
  )
}
