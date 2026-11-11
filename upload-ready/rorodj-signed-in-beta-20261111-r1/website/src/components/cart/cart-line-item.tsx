import type { ReactNode } from 'react'
import Link from 'next/link'
import { Music4, Package } from 'lucide-react'
import { Badge, Price } from '@/components/ui'
import type { Currency } from '@/lib/money'
import type { CartLine } from '@/server/services/cart-service'

interface CartLineItemProps {
  line: CartLine
  artworkUrl: string | null
  /** Where the item can be viewed, when a page for it exists. */
  href: string | null
  /** Quantity/remove controls. Omitted on the checkout review. */
  controls?: ReactNode
}

/**
 * One line of the basket: artwork, title, seller, the selected licence tier or
 * package, and the line total. Every money value shown here is the server's —
 * `unitPriceMinor` has already been repriced against the live tier.
 */
export function CartLineItem({ line, artworkUrl, href, controls }: CartLineItemProps) {
  const currency = line.currency as Currency
  const isLicence = line.kind === 'TRACK_LICENCE'

  const title = href ? (
    <Link href={href} className="hover:underline">
      {line.title}
    </Link>
  ) : (
    line.title
  )

  return (
    <li
      className="flex gap-3 rounded-[var(--radius-card)] border p-3 sm:gap-4 sm:p-4"
      style={{
        borderColor: line.isAvailable ? 'var(--border-subtle)' : 'var(--border-strong)',
        backgroundColor: 'var(--surface-raised)',
      }}
    >
      <div
        className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-[var(--radius-control)] sm:size-20"
        style={{ backgroundColor: 'var(--surface-inset)' }}
      >
        {artworkUrl ? (
          <img src={artworkUrl} alt="" loading="lazy" className="size-full object-cover" />
        ) : isLicence ? (
          <Music4 aria-hidden="true" className="size-6" style={{ color: 'var(--text-muted)' }} />
        ) : (
          <Package aria-hidden="true" className="size-6" style={{ color: 'var(--text-muted)' }} />
        )}
      </div>

      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
          <div className="min-w-0">
            <p className="text-sm font-semibold break-words" style={{ color: 'var(--text-primary)' }}>
              {title}
            </p>
            {line.sellerHandle ? (
              <Link
                href={`/u/${line.sellerHandle}`}
                className="text-xs hover:underline"
                style={{ color: 'var(--text-secondary)' }}
              >
                @{line.sellerHandle}
              </Link>
            ) : null}
          </div>

          <div className="text-right">
            <Price
              amountMinor={line.lineTotalMinor}
              currency={currency}
              size="sm"
              freeLabel={null}
              {...(line.previousPriceMinor !== null
                ? { originalMinor: line.previousPriceMinor * line.quantity }
                : {})}
            />
            {line.quantity > 1 ? (
              <p className="text-xs tabular-nums" style={{ color: 'var(--text-muted)' }}>
                <Price amountMinor={line.unitPriceMinor} currency={currency} size="sm" freeLabel={null} /> each
              </p>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Badge
            label={isLicence ? 'Track licence' : 'Service package'}
            tone="neutral"
            size="sm"
          />
          {line.subtitle ? <Badge label={line.subtitle} tone="accent" size="sm" /> : null}
          {line.priceChanged ? <Badge label="Price changed" tone="warning" size="sm" /> : null}
        </div>

        {line.unavailableMessage ? (
          <p className="text-xs font-medium" style={{ color: 'var(--text-primary)' }}>
            {line.unavailableMessage}
          </p>
        ) : null}

        {controls}
      </div>
    </li>
  )
}
