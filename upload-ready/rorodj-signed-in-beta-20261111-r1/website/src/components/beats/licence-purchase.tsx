'use client'

import { useState, useTransition } from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { Badge, Price, Spinner } from '@/components/ui'
import { errorMessage, sendJson } from '@/components/cart/cart-client'
import type { Currency } from '@/lib/money'

/**
 * Pick a tier and put it in the cart.
 *
 * The only interactive leaf of the licence table, so the comparison itself stays
 * a server component. Nothing here knows a price: the id of the chosen tier is
 * the whole request body, and the API resolves price, currency and seller from
 * the tier row. The prices below are rendered from the server's values purely to
 * label the choice.
 */

export interface LicencePurchaseOption {
  id: string
  name: string
  priceMinor: number
  currency: string
  isExclusive: boolean
}

interface LicencePurchaseProps {
  trackId: string
  options: LicencePurchaseOption[]
  isSignedIn: boolean
}

export function LicencePurchase({ trackId, options, isSignedIn }: LicencePurchaseProps) {
  const router = useRouter()
  const pathname = usePathname()
  const [isRefreshing, startTransition] = useTransition()
  // The server hands the tiers over in its own order; the first one is the entry
  // tier, which is the sensible default selection.
  const [selectedId, setSelectedId] = useState(options[0]?.id ?? '')
  const [isSending, setIsSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [added, setAdded] = useState<string | null>(null)

  if (options.length === 0) return null

  const busy = isSending || isRefreshing
  const selected = options.find((option) => option.id === selectedId) ?? options[0]

  async function addToCart() {
    if (!selected) return
    setIsSending(true)
    setError(null)
    setAdded(null)
    try {
      await sendJson('/api/cart/items', 'POST', {
        kind: 'TRACK_LICENCE',
        trackId,
        optionId: selected.id,
        quantity: 1,
      })
      setAdded(selected.name)
      // The cart badge and the cart page are server-rendered, so the new line
      // comes back from the database rather than from a local guess.
      startTransition(() => router.refresh())
    } catch (cause) {
      // The service refuses a producer buying their own track, a withdrawn tier
      // and an exclusive that has already sold, each with buyer-facing wording.
      setError(errorMessage(cause))
    } finally {
      setIsSending(false)
    }
  }

  return (
    <div
      className="flex flex-col gap-3 rounded-[var(--radius-card)] border p-4"
      style={{ backgroundColor: 'var(--surface-raised)', borderColor: 'var(--border-subtle)' }}
    >
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
          Choose a licence
        </legend>
        {options.map((option) => {
          const isChecked = option.id === selected?.id
          return (
            <label
              key={option.id}
              className="flex cursor-pointer items-center gap-3 rounded-[var(--radius-control)] border p-3"
              style={{
                borderColor: isChecked ? 'var(--accent)' : 'var(--border-subtle)',
                backgroundColor: isChecked ? 'var(--accent-soft)' : 'transparent',
              }}
            >
              <input
                type="radio"
                name={`licence-${trackId}`}
                value={option.id}
                checked={isChecked}
                onChange={() => {
                  setSelectedId(option.id)
                  setAdded(null)
                  setError(null)
                }}
                className="size-4 shrink-0 accent-[var(--accent)]"
              />
              <span className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                <span className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
                  {option.name}
                </span>
                {option.isExclusive ? <Badge label="Exclusive" tone="accent" size="sm" /> : null}
              </span>
              <Price
                amountMinor={option.priceMinor}
                currency={option.currency as Currency}
                size="md"
                tone="accent"
                compact
              />
            </label>
          )
        })}
      </fieldset>

      {isSignedIn ? (
        <button
          type="button"
          onClick={addToCart}
          disabled={busy}
          className="inline-flex w-full items-center justify-center gap-2 rounded-[var(--radius-control)] px-4 py-3 text-sm font-semibold transition-opacity disabled:pointer-events-none disabled:opacity-60 sm:w-auto"
          style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
        >
          {busy ? <Spinner size="sm" /> : null}
          {busy ? 'Adding…' : 'License Beat'}
        </button>
      ) : (
        // A licence is granted to an account, so a visitor signs in first and
        // comes straight back to this beat.
        <Link
          href={`/signin?next=${encodeURIComponent(pathname)}`}
          className="inline-flex w-full items-center justify-center rounded-[var(--radius-control)] px-4 py-3 text-sm font-semibold sm:w-auto"
          style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
        >
          Sign in to license this beat
        </Link>
      )}

      {added ? (
        <p role="status" className="text-sm" style={{ color: 'var(--text-primary)' }}>
          {added} added to your cart.{' '}
          <Link href="/cart" className="underline" style={{ color: 'var(--accent)' }}>
            Go to cart
          </Link>
        </p>
      ) : null}

      {error ? (
        <p role="alert" className="text-sm" style={{ color: 'var(--text-primary)' }}>
          {error}
        </p>
      ) : null}
    </div>
  )
}
