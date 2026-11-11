'use client'

import { useRouter } from 'next/navigation'
import { useState, type FormEvent, type ReactNode } from 'react'

/**
 * Shared submit handling for the auth forms.
 *
 * Errors come back from the API in the shape `{ error: { message, fieldErrors } }`,
 * and are surfaced verbatim: the sign-in endpoint deliberately returns one
 * generic message whether the address is unknown or the password is wrong, so
 * rewording it here could reintroduce the account-existence leak it avoids.
 */

export interface AuthFormProps {
  action: string
  submitLabel: string
  pendingLabel: string
  children: ReactNode
  /** Where to go on success. Same-site paths only. */
  redirectTo?: string
  /** Rendered instead of a redirect when the endpoint has no session to give. */
  successMessage?: string
  footer?: ReactNode
}

interface ApiError {
  error?: { message?: string; fieldErrors?: Record<string, string[]> }
}

function readCsrfCookie(): string {
  const match = document.cookie.match(/(?:^|;\s*)roro_csrf=([^;]*)/)
  return match ? decodeURIComponent(match[1]) : ''
}

export function AuthForm({
  action,
  submitLabel,
  pendingLabel,
  children,
  redirectTo,
  successMessage,
  footer,
}: AuthFormProps) {
  const router = useRouter()
  const [pending, setPending] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({})
  const [done, setDone] = useState(false)

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setPending(true)
    setMessage(null)
    setFieldErrors({})

    const formData = new FormData(event.currentTarget)
    const payload: Record<string, string> = {}
    for (const [key, value] of formData.entries()) {
      if (typeof value === 'string' && value !== '') payload[key] = value
    }

    try {
      const response = await fetch(action, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-roro-csrf': readCsrfCookie() },
        body: JSON.stringify(payload),
      })

      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as ApiError
        setFieldErrors(body.error?.fieldErrors ?? {})
        setMessage(body.error?.message ?? 'Something went wrong. Please try again.')
        return
      }

      if (successMessage) {
        setDone(true)
        setMessage(successMessage)
        return
      }

      // A full refresh, not a client push: the session cookie was just set and
      // every server component needs to re-read it.
      router.replace(redirectTo ?? '/')
      router.refresh()
    } catch {
      setMessage('Could not reach the server. Check your connection and try again.')
    } finally {
      setPending(false)
    }
  }

  if (done) {
    return (
      <p
        className="rounded-[var(--radius-control)] border p-4 text-sm"
        style={{
          borderColor: 'var(--border-subtle)',
          backgroundColor: 'var(--surface-inset)',
          color: 'var(--text-primary)',
        }}
        role="status"
      >
        {message}
      </p>
    )
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
      {message ? (
        <p
          className="rounded-[var(--radius-control)] border p-3 text-sm"
          style={{
            borderColor: 'var(--color-danger-500)',
            color: 'var(--color-danger-500)',
          }}
          role="alert"
        >
          {message}
        </p>
      ) : null}

      <FieldErrorContext.Provider value={fieldErrors}>{children}</FieldErrorContext.Provider>

      <button
        type="submit"
        disabled={pending}
        className="rounded-[var(--radius-control)] px-4 py-2.5 text-sm font-semibold disabled:opacity-60"
        style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
      >
        {pending ? pendingLabel : submitLabel}
      </button>

      {footer}
    </form>
  )
}

import { createContext, useContext } from 'react'

const FieldErrorContext = createContext<Record<string, string[]>>({})

export function AuthField({
  name,
  label,
  type = 'text',
  autoComplete,
  required = true,
  hint,
  defaultValue,
}: {
  name: string
  label: string
  type?: string
  autoComplete?: string
  required?: boolean
  hint?: string
  defaultValue?: string
}) {
  const errors = useContext(FieldErrorContext)[name]
  const id = `auth-${name}`
  const describedBy = [hint ? `${id}-hint` : null, errors ? `${id}-error` : null]
    .filter(Boolean)
    .join(' ')

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
        {label}
      </label>
      <input
        id={id}
        name={name}
        type={type}
        autoComplete={autoComplete}
        required={required}
        defaultValue={defaultValue}
        aria-invalid={errors ? true : undefined}
        aria-describedby={describedBy || undefined}
        className="rounded-[var(--radius-control)] border px-3 py-2.5 text-sm outline-none"
        style={{
          borderColor: errors ? 'var(--color-danger-500)' : 'var(--border-subtle)',
          backgroundColor: 'var(--surface-base)',
          color: 'var(--text-primary)',
        }}
      />
      {hint ? (
        <p id={`${id}-hint`} className="text-xs" style={{ color: 'var(--text-muted)' }}>
          {hint}
        </p>
      ) : null}
      {errors ? (
        <p id={`${id}-error`} className="text-xs" style={{ color: 'var(--color-danger-500)' }}>
          {errors.join(' ')}
        </p>
      ) : null}
    </div>
  )
}
