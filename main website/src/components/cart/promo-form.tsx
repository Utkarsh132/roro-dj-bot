'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Tag } from 'lucide-react'
import { Button, Input } from '@/components/ui'
import { errorMessage, sendJson } from './cart-client'

interface PromoFormProps {
  /** The code stored on the cart, if any. */
  appliedCode: string | null
  /** Whether the server actually counted it towards the discount. */
  isApplied: boolean
  /** The server's verdict — including why a stored code is not discounting. */
  message: string | null
}

/**
 * Promo code entry.
 *
 * The form posts a code and nothing else; whether it is valid, and what it is
 * worth, is decided server-side and read back from the refreshed totals.
 */
export function PromoForm({ appliedCode, isApplied, message }: PromoFormProps) {
  const router = useRouter()
  const [isRefreshing, startTransition] = useTransition()
  const [isSending, setIsSending] = useState(false)
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)

  const busy = isSending || isRefreshing

  async function run(action: () => Promise<unknown>) {
    setIsSending(true)
    setError(null)
    try {
      await action()
      setCode('')
      startTransition(() => router.refresh())
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setIsSending(false)
    }
  }

  if (appliedCode) {
    return (
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-3">
          <span
            className="inline-flex min-w-0 items-center gap-2 rounded-[var(--radius-pill)] border px-3 py-1.5 text-xs font-semibold"
            style={{
              borderColor: isApplied ? 'var(--accent)' : 'var(--border-subtle)',
              backgroundColor: isApplied ? 'var(--accent-soft)' : 'transparent',
              color: isApplied ? 'var(--accent)' : 'var(--text-secondary)',
            }}
          >
            <Tag aria-hidden="true" className="size-3.5 shrink-0" />
            <span className="truncate">{appliedCode}</span>
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            isLoading={busy}
            onClick={() => run(() => sendJson('/api/cart/promo', 'DELETE'))}
          >
            Remove
          </Button>
        </div>
        {message ? (
          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            {message}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="text-xs" style={{ color: 'var(--text-primary)' }}>
            {error}
          </p>
        ) : null}
      </div>
    )
  }

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        const trimmed = code.trim()
        if (trimmed.length < 2) {
          setError('Enter a promo code.')
          return
        }
        void run(() => sendJson('/api/cart/promo', 'POST', { code: trimmed }))
      }}
    >
      <label htmlFor="promo-code" className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
        Promo code
      </label>
      <div className="flex gap-2">
        <Input
          id="promo-code"
          name="code"
          size="sm"
          autoComplete="off"
          placeholder="e.g. WELCOME10"
          value={code}
          onChange={(event) => setCode(event.target.value.toUpperCase())}
          invalid={Boolean(error)}
        />
        <Button type="submit" variant="outline" size="sm" isLoading={busy}>
          Apply
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-xs" style={{ color: 'var(--text-primary)' }}>
          {error}
        </p>
      ) : null}
      {!error && message ? (
        <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
          {message}
        </p>
      ) : null}
    </form>
  )
}
