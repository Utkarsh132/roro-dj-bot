import Link from 'next/link'
import { getDictionary } from '@/lib/i18n/server'
import type { Metadata } from 'next'
import { cookies } from 'next/headers'
import { ShoppingCart } from 'lucide-react'
import { GUEST_CART_COOKIE, getCurrentUser } from '@/lib/auth'
import { resolveAssetUrls } from '@/lib/asset-url'
import { db } from '@/lib/db'
import { getCartWithTotals, type CartLine } from '@/server/services/cart-service'
import { EmptyState } from '@/components/ui'
import { CartLineItem } from '@/components/cart/cart-line-item'
import { LineControls } from '@/components/cart/line-controls'
import { OrderSummary } from '@/components/cart/order-summary'
import { PromoForm } from '@/components/cart/promo-form'
import { BetaPaymentsNotice } from '@/components/commerce/beta-notice'
import { isFeatureEnabled } from '@/lib/feature-flags'

export const metadata: Metadata = {
  title: 'Cart',
  description: 'Review the licences and service packages in your RORO basket.',
}

// A basket is per-visitor and repriced on every read, so it must never be
// served from a cache.
export const dynamic = 'force-dynamic'

export default async function CartPage() {
  const t = await getDictionary()
  // Buying is off during the beta — see the PAYMENTS flag. The cart is
  // replaced rather than emptied: telling someone their cart is empty when it
  // is not would be a lie, and hiding the page entirely leaves a dead link in
  // the header.
  if (!(await isFeatureEnabled('PAYMENTS', await getCurrentUser()))) {
    return (
      <main id="main" className="shell-mid py-10">
        <BetaPaymentsNotice variant="page" />
      </main>
    )
  }

  const actor = await getCurrentUser()
  // A signed-out basket is addressed by the guest token cookie; reading it here
  // never mints one, so visiting /cart cannot create a cart row.
  const guestToken = actor ? null : ((await cookies()).get(GUEST_CART_COOKIE)?.value ?? null)

  // A visitor with neither an account nor a token has no basket to look up, and
  // asking for one would be an error rather than an empty result.
  const cart = actor || guestToken ? await getCartWithTotals(actor, { guestToken }) : null
  const allLines = cart ? [...cart.lines, ...cart.unavailableLines] : []

  const urls = await resolveAssetUrls(allLines.map((line) => line.artworkAssetId))
  const trackHrefs = await trackHrefMap(allLines)

  const itemCount = cart ? cart.lines.reduce((total, line) => total + line.quantity, 0) : 0
  const isEmpty = cart === null || allLines.length === 0

  return (
    <main id="main" className="shell-mid py-8">
      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl" style={{ color: 'var(--text-primary)' }}>
          Cart
        </h1>
        <p className="mt-1 text-sm" style={{ color: 'var(--text-secondary)' }}>
          {t.misc.cartRepriced}
        </p>
      </header>

      {isEmpty || !cart ? (
        <div
          className="rounded-[var(--radius-card)] border"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
        >
          <EmptyState
            icon={<ShoppingCart aria-hidden="true" className="size-6" style={{ color: 'var(--text-muted)' }} />}
            title="Your cart is empty"
            description="Licences and service packages you add will show up here."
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
      ) : (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
          <div className="flex min-w-0 flex-col gap-4">
            {cart.hasPriceChanges ? (
              <p
                className="rounded-[var(--radius-control)] border px-3 py-2 text-xs"
                style={{ borderColor: 'var(--border-strong)', color: 'var(--text-secondary)' }}
              >
                A price in this basket changed since you added it. The amounts below are the current
                ones and are what you would be charged.
              </p>
            ) : null}

            <ul className="flex flex-col gap-3">
              {cart.lines.map((line) => (
                <CartLineItem
                  key={line.itemId}
                  line={line}
                  artworkUrl={line.artworkAssetId ? (urls.get(line.artworkAssetId) ?? null) : null}
                  href={line.trackId ? (trackHrefs.get(line.trackId) ?? null) : null}
                  controls={<LineControls itemId={line.itemId} quantity={line.quantity} />}
                />
              ))}
            </ul>

            {cart.unavailableLines.length > 0 ? (
              <section className="flex flex-col gap-3">
                <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                  Not available
                </h2>
                <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                  {t.misc.cartUnavailable}
                </p>
                <ul className="flex flex-col gap-3">
                  {cart.unavailableLines.map((line) => (
                    <CartLineItem
                      key={line.itemId}
                      line={line}
                      artworkUrl={line.artworkAssetId ? (urls.get(line.artworkAssetId) ?? null) : null}
                      href={line.trackId ? (trackHrefs.get(line.trackId) ?? null) : null}
                      controls={<LineControls itemId={line.itemId} quantity={line.quantity} removeOnly />}
                    />
                  ))}
                </ul>
              </section>
            ) : null}
          </div>

          <div className="flex flex-col gap-4 lg:sticky lg:top-20">
            <OrderSummary
              totals={cart.totals}
              tax={cart.tax}
              itemCount={itemCount}
              footnote="Tax shown is a preview for the country on your account. The binding assessment happens when the order is placed."
            >
              <div className="flex flex-col gap-4">
                <PromoForm
                  appliedCode={cart.promoCode}
                  isApplied={cart.promoApplied}
                  message={cart.promoMessage}
                />

                {actor ? (
                  <Link
                    href="/checkout"
                    aria-disabled={cart.lines.length === 0}
                    className="inline-flex h-12 w-full items-center justify-center rounded-[var(--radius-control)] text-base font-semibold aria-disabled:pointer-events-none aria-disabled:opacity-50"
                    style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
                  >
                    Go to checkout
                  </Link>
                ) : (
                  <div className="flex flex-col gap-2">
                    <Link
                      href="/signin"
                      className="inline-flex h-12 w-full items-center justify-center rounded-[var(--radius-control)] text-base font-semibold"
                      style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
                    >
                      Sign in to check out
                    </Link>
                    <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                      {t.misc.cartGuestMerge}
                    </p>
                  </div>
                )}
              </div>
            </OrderSummary>
          </div>
        </div>
      )}
    </main>
  )
}

/** Track slugs for the lines that point at a track, resolved in one query. */
async function trackHrefMap(lines: CartLine[]): Promise<Map<string, string>> {
  const trackIds = lines.flatMap((line) => (line.trackId ? [line.trackId] : []))
  if (trackIds.length === 0) return new Map()

  const tracks = await db.track.findMany({
    where: { id: { in: trackIds } },
    select: { id: true, slug: true },
  })
  return new Map(tracks.map((track) => [track.id, `/beats/${track.slug}`]))
}
