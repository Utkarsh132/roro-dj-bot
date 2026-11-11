'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Minus, Plus, Trash2 } from 'lucide-react'
import { Spinner } from '@/components/ui'
import { errorMessage, sendJson } from './cart-client'

const MAX_QUANTITY = 20

interface LineControlsProps {
  itemId: string
  quantity: number
  /** Set for a line that cannot be bought: only removal stays useful. */
  removeOnly?: boolean
}

/**
 * Quantity and removal for one cart line.
 *
 * Every change is written by the API and then re-read by the server on
 * `router.refresh()` — the new quantity, line total and order summary all come
 * back from the server's own pricing rather than being patched in locally.
 */
export function LineControls({ itemId, quantity, removeOnly = false }: LineControlsProps) {
  const router = useRouter()
  const [isRefreshing, startTransition] = useTransition()
  const [isSending, setIsSending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const busy = isSending || isRefreshing

  async function run(action: () => Promise<unknown>) {
    setIsSending(true)
    setError(null)
    try {
      await action()
      startTransition(() => router.refresh())
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setIsSending(false)
    }
  }

  const setQuantity = (next: number) =>
    run(() => sendJson(`/api/cart/items/${itemId}`, 'PATCH', { quantity: next }))

  const remove = () => run(() => sendJson(`/api/cart/items/${itemId}`, 'DELETE'))

  return (
    <div className="flex flex-col items-start gap-1.5">
      <div className="flex items-center gap-2">
        {removeOnly ? null : (
          <div
            className="flex items-center rounded-[var(--radius-control)] border"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <StepButton
              label="Decrease quantity"
              disabled={busy || quantity <= 1}
              onClick={() => setQuantity(quantity - 1)}
            >
              <Minus aria-hidden="true" className="size-3.5" />
            </StepButton>
            <span
              aria-live="polite"
              className="min-w-8 text-center text-sm tabular-nums"
              style={{ color: 'var(--text-primary)' }}
            >
              {quantity}
            </span>
            <StepButton
              label="Increase quantity"
              disabled={busy || quantity >= MAX_QUANTITY}
              onClick={() => setQuantity(quantity + 1)}
            >
              <Plus aria-hidden="true" className="size-3.5" />
            </StepButton>
          </div>
        )}

        <button
          type="button"
          onClick={remove}
          disabled={busy}
          className="inline-flex items-center gap-1.5 rounded-[var(--radius-control)] px-2 py-1.5 text-xs font-medium transition-opacity disabled:pointer-events-none disabled:opacity-50"
          style={{ color: 'var(--text-secondary)' }}
        >
          {busy ? (
            <Spinner size="sm" />
          ) : (
            <Trash2 aria-hidden="true" className="size-3.5" />
          )}
          Remove
        </button>
      </div>

      {error ? (
        <p role="alert" className="text-xs" style={{ color: 'var(--text-primary)' }}>
          {error}
        </p>
      ) : null}
    </div>
  )
}

function StepButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string
  disabled: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="inline-flex size-8 items-center justify-center transition-opacity disabled:pointer-events-none disabled:opacity-40"
      style={{ color: 'var(--text-primary)' }}
    >
      {children}
    </button>
  )
}
