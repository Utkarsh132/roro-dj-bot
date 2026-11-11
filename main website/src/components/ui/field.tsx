'use client'

import { useId, type ReactNode } from 'react'
import { cn } from '@/lib/cn'
import { Label } from './label'

export interface FieldRenderProps {
  /** Put this on the control so the label's `htmlFor` resolves. */
  id: string
  /** Already combines the hint and the error ids; undefined when neither exists. */
  'aria-describedby': string | undefined
  'aria-invalid': true | undefined
  required: boolean | undefined
}

export interface FieldProps {
  label: string
  /**
   * Either a plain control (wire the ids yourself via `htmlFor`) or a function
   * that receives the generated ids — the function form is what guarantees
   * aria-describedby and aria-invalid never drift out of sync with the markup.
   */
  children: ReactNode | ((field: FieldRenderProps) => ReactNode)
  hint?: string
  error?: string
  required?: boolean
  optional?: boolean
  /** Override the generated control id, e.g. to match a server-rendered form. */
  id?: string
  className?: string
}

export function Field({
  label,
  children,
  hint,
  error,
  required,
  optional,
  id,
  className,
}: FieldProps) {
  const generatedId = useId()
  const controlId = id ?? generatedId
  const hintId = `${controlId}-hint`
  const errorId = `${controlId}-error`

  // The error is listed last so it is the final thing announced after the label
  // and the hint.
  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(' ')

  const render: FieldRenderProps = {
    id: controlId,
    'aria-describedby': describedBy || undefined,
    'aria-invalid': error ? true : undefined,
    required: required || undefined,
  }

  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <Label htmlFor={controlId} required={required} optional={optional}>
        {label}
      </Label>

      {typeof children === 'function' ? children(render) : children}

      {hint ? (
        <p id={hintId} className="text-xs" style={{ color: 'var(--text-muted)' }}>
          {hint}
        </p>
      ) : null}

      {error ? (
        <p
          id={errorId}
          role="alert"
          className="text-xs font-medium"
          style={{ color: 'var(--color-danger-500)' }}
        >
          {error}
        </p>
      ) : null}
    </div>
  )
}
