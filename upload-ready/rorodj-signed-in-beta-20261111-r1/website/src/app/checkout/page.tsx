import Link from 'next/link'
import type { Metadata } from 'next'
import { LogIn, ShoppingCart } from 'lucide-react'
import { getCurrentUser } from '@/lib/auth'
import { resolveAssetUrls } from '@/lib/asset-url'
import { db } from '@/lib/db'
import { getCartWithTotals, type CartLine } from '@/server/services/cart-service'
import { EmptyState } from '@/components/ui'
import { CartLineItem } from '@/components/cart/cart-line-item'
import { CheckoutForm } from '@/components/cart/checkout-form'
import { OrderSummary } from '@/components/cart/order-summary'
import { BetaPaymentsNotice } from '@/components/commerce/beta-notice'
import { isFeatureEnabled } from '@/lib/feature-flags'

export const metadata: Metadata = {
  title: 'Checkout',
  description: 'Review your order and place it. Payments in this demo are simulated.',
}

export const dynamic = 'force-dynamic'

export default async function CheckoutPage() {
  if (!(await isFeatureEnabled('PAYMENTS', await getCurrentUser()))) {
    return (
      <main id="main" className="shell-mid py-10">
        <BetaPaymentsNotice variant="page" />
      </main>
    )
  }

  const actor = await getCurrentUser()

  if (!actor) {
    return (
      <Shell>
        <div
          className="rounded-[var(--radius-card)] border"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
        >
          <EmptyState
            icon={<LogIn aria-hidden="true" className="size-6" style={{ color: 'var(--text-muted)' }} />}
            title="Sign in to check out"
            description="An order is created against your account, so checkout needs you signed in. Your basket is kept and merged in when you do."
            action={
              <Link
                href="/signin"
                className="inline-flex h-10 items-center rounded-[var(--radius-control)] px-4 text-sm font-semibold"
                style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
              >
                Sign in
              </Link>
            }
            secondaryAction={
              <Link href="/cart" className="text-sm underline" style={{ color: 'var(--accent)' }}>
                Back to cart
              </Link>
            }
          />
        </div>
      </Shell>
    )
  }

  const cart = await getCartWithTotals(actor)
  const allLines = [...cart.lines, ...cart.unavailableLines]

  if (allLines.length === 0) {
    return (
      <Shell>
        <div
          className="rounded-[var(--radius-card)] border"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
        >
          <EmptyState
            icon={<ShoppingCart aria-hidden="true" className="size-6" style={{ color: 'var(--text-muted)' }} />}
            title="There is nothing to check out"
            description="Add a licence or a service package to your basket first."
            action={
              <Link
                href="/beats"
                className="inline-flex h-10 items-center rounded-[var(--radius-control)] px-4 text-sm font-semibold"
                style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
              >
                Browse beats
              </Link>
            }
          />
        </div>
      </Shell>
    )
  }

  const urls = await resolveAssetUrls(allLines.map((line) => line.artworkAssetId))
  const trackHrefs = await trackHrefMap(allLines)
  const itemCount = cart.lines.reduce((total, line) => total + line.quantity, 0)
  const hasBlockedLines = cart.unavailableLines.length > 0

  return (
    <Shell>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
        <section aria-labelledby="review-heading" className="flex min-w-0 flex-col gap-3">
          <h2 id="review-heading" className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
            Review your order
          </h2>

          <ul className="flex flex-col gap-3">
            {cart.lines.map((line) => (
              <CartLineItem
                key={line.itemId}
                line={line}
                artworkUrl={line.artworkAssetId ? (urls.get(line.artworkAssetId) ?? null) : null}
                href={line.trackId ? (trackHrefs.get(line.trackId) ?? null) : null}
              />
            ))}
          </ul>

          {hasBlockedLines ? (
            <div
              className="flex flex-col gap-3 rounded-[var(--radius-card)] border p-3"
              style={{ borderColor: 'var(--border-strong)' }}
            >
              <p className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                Remove these before placing the order
              </p>
              <ul className="flex flex-col gap-3">
                {cart.unavailableLines.map((line) => (
                  <CartLineItem
                    key={line.itemId}
                    line={line}
                    artworkUrl={line.artworkAssetId ? (urls.get(line.artworkAssetId) ?? null) : null}
                    href={line.trackId ? (trackHrefs.get(line.trackId) ?? null) : null}
                  />
                ))}
              </ul>
              <Link href="/cart" className="text-xs underline" style={{ color: 'var(--accent)' }}>
                Edit your cart
              </Link>
            </div>
          ) : (
            <Link href="/cart" className="text-xs underline" style={{ color: 'var(--accent)' }}>
              Edit your cart
            </Link>
          )}
        </section>

        <div className="flex flex-col gap-4 lg:sticky lg:top-20">
          <OrderSummary
            totals={cart.totals}
            tax={cart.tax}
            itemCount={itemCount}
            footnote="These totals are the server's. When you place the order every price is re-read from the live listing inside one transaction, so what is shown is what is recorded."
          >
            <CheckoutForm
              defaultBillingName={actor.displayName}
              defaultCountry={null}
              canPlaceOrder={!hasBlockedLines && cart.lines.length > 0}
              blockedReason={
                hasBlockedLines
                  ? 'One or more items can no longer be bought. Remove them in your cart to continue.'
                  : undefined
              }
            />
          </OrderSummary>
        </div>
      </div>
    </Shell>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main id="main" className="shell-mid py-8">
      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl" style={{ color: 'var(--text-primary)' }}>
          Checkout
        </h1>
        <p className="mt-1 text-sm" style={{ color: 'var(--text-secondary)' }}>
          No card details are collected or stored at any point.
        </p>
      </header>
      {children}
    </main>
  )
}

async function trackHrefMap(lines: CartLine[]): Promise<Map<string, string>> {
  const trackIds = lines.flatMap((line) => (line.trackId ? [line.trackId] : []))
  if (trackIds.length === 0) return new Map()

  const tracks = await db.track.findMany({
    where: { id: { in: trackIds } },
    select: { id: true, slug: true },
  })
  return new Map(tracks.map((track) => [track.id, `/beats/${track.slug}`]))
}
