import type { ReactNode } from 'react'
import { Price } from '@/components/ui'
import type { OrderTotals } from '@/lib/money'
import type { CartView } from '@/server/services/cart-service'

interface OrderSummaryProps {
  totals: OrderTotals
  tax: CartView['tax']
  itemCount: number
  /** Promo entry on the cart; the place-order form on checkout. */
  children?: ReactNode
  footnote?: ReactNode
}

/**
 * The order summary.
 *
 * Every figure here is rendered straight from the server's `OrderTotals`. The
 * browser never adds a line total or applies a percentage: a total derived in
 * the client can disagree with the one the checkout transaction charges, and
 * the buyer would have no way to tell which is real.
 */
export function OrderSummary({ totals, tax, itemCount, children, footnote }: OrderSummaryProps) {
  const currency = totals.currency

  return (
    <section
      aria-labelledby="order-summary-heading"
      className="flex flex-col gap-4 rounded-[var(--radius-card)] border p-4 sm:p-5"
      style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
    >
      <h2
        id="order-summary-heading"
        className="text-sm font-semibold tracking-tight"
        style={{ color: 'var(--text-primary)' }}
      >
        Order summary
      </h2>

      <dl className="flex flex-col gap-2 text-sm">
        <Row label={`Subtotal (${itemCount} ${itemCount === 1 ? 'item' : 'items'})`}>
          <Price amountMinor={totals.subtotalMinor} currency={currency} size="sm" freeLabel={null} />
        </Row>

        {totals.discountMinor > 0 ? (
          <Row label="Discount" tone="accent">
            <span style={{ color: 'var(--accent)' }}>
              −<Price amountMinor={totals.discountMinor} currency={currency} size="sm" freeLabel={null} />
            </span>
          </Row>
        ) : null}

        <Row label={tax?.label ?? 'Tax'}>
          <Price amountMinor={totals.taxMinor} currency={currency} size="sm" freeLabel={null} />
        </Row>
      </dl>

      {tax?.note ? (
        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
          {tax.note}
        </p>
      ) : null}

      <div
        className="flex items-center justify-between border-t pt-3"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <span className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
          Total
        </span>
        <Price
          amountMinor={totals.totalMinor}
          currency={currency}
          size="lg"
          tone="accent"
          freeLabel={null}
        />
      </div>

      {children}

      {footnote ? (
        <p className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
          {footnote}
        </p>
      ) : null}
    </section>
  )
}

function Row({
  label,
  tone = 'default',
  children,
}: {
  label: string
  tone?: 'default' | 'accent'
  children: ReactNode
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt style={{ color: tone === 'accent' ? 'var(--accent)' : 'var(--text-secondary)' }}>{label}</dt>
      <dd className="tabular-nums" style={{ color: 'var(--text-primary)' }}>
        {children}
      </dd>
    </div>
  )
}
