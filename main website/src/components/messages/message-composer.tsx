'use client'

import { useRouter } from 'next/navigation'
import { useId, useState, useTransition } from 'react'
import { Check, Send } from 'lucide-react'
import { sendJson } from '@/components/cart/cart-client'

/**
 * Reply box and read cursor for a thread.
 *
 * Both call routes that already exist — `POST /api/conversations/:id/messages`
 * and `/read` — which carry the CSRF pair and assert participation inside the
 * service. After a successful write the server component is refreshed rather
 * than the message being spliced in locally, so what is on screen is what the
 * database stored.
 */
export function MessageComposer({
  conversationId,
  unreadCount,
}: {
  conversationId: string
  unreadCount: number
}) {
  const router = useRouter()
  const fieldId = useId()
  const [value, setValue] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [read, setRead] = useState(unreadCount === 0)
  const [pending, startTransition] = useTransition()

  function send() {
    const body = value.trim()
    if (!body) return
    setError(null)
    startTransition(async () => {
      try {
        await sendJson(`/api/conversations/${conversationId}/messages`, 'POST', { kind: 'TEXT', body })
        setValue('')
        router.refresh()
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'The message could not be sent.')
      }
    })
  }

  function markRead() {
    setError(null)
    startTransition(async () => {
      try {
        await sendJson(`/api/conversations/${conversationId}/read`, 'POST', undefined)
        setRead(true)
        router.refresh()
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'That did not work.')
      }
    })
  }

  return (
    <div
      className="border-t p-3"
      style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
    >
      {!read ? (
        <button
          type="button"
          onClick={markRead}
          disabled={pending}
          className="mb-2 inline-flex items-center gap-1.5 text-xs font-medium disabled:opacity-50"
          style={{ color: 'var(--accent)' }}
        >
          <Check aria-hidden="true" className="size-3.5" />
          Mark this thread as read ({unreadCount} unread)
        </button>
      ) : null}

      <form
        className="flex items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          send()
        }}
      >
        <label className="visually-hidden" htmlFor={fieldId}>
          Write a message
        </label>
        <textarea
          id={fieldId}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder="Write a message"
          rows={2}
          maxLength={5000}
          className="min-h-11 w-full min-w-0 resize-y rounded-[var(--radius-control)] border px-3 py-2 text-sm"
          style={{
            borderColor: 'var(--border-subtle)',
            backgroundColor: 'var(--surface-base)',
            color: 'var(--text-primary)',
          }}
        />
        <button
          type="submit"
          disabled={pending || value.trim().length === 0}
          className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-[var(--radius-control)] px-4 text-sm font-semibold disabled:opacity-50"
          style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
        >
          <Send aria-hidden="true" className="size-4" />
          Send
        </button>
      </form>

      {error ? (
        <p role="alert" className="mt-2 text-xs" style={{ color: 'var(--color-danger-600)' }}>
          {error}
        </p>
      ) : null}
    </div>
  )
}
