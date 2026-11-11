'use client'

import { useId } from 'react'
import { cn } from '@/lib/cn'

export type SwitchSize = 'sm' | 'md'

export interface SwitchProps {
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  label: string
  description?: string
  /** Keeps `label` as the accessible name without rendering it. */
  hideLabel?: boolean
  disabled?: boolean
  size?: SwitchSize
  id?: string
  className?: string
}

const TRACK_CLASSES: Record<SwitchSize, string> = {
  sm: 'h-5 w-9',
  md: 'h-6 w-11',
}

const THUMB_CLASSES: Record<SwitchSize, { base: string; on: string; off: string }> = {
  sm: { base: 'size-4', on: 'translate-x-4', off: 'translate-x-0.5' },
  md: { base: 'size-5', on: 'translate-x-5', off: 'translate-x-0.5' },
}

/**
 * A `role="switch"` button rather than a checkbox: a switch takes effect
 * immediately, whereas a checkbox implies a pending Save. Use `Checkbox` inside
 * forms and this inside settings.
 */
export function Switch({
  checked,
  onCheckedChange,
  label,
  description,
  hideLabel = false,
  disabled = false,
  size = 'md',
  id,
  className,
}: SwitchProps) {
  const generatedId = useId()
  const switchId = id ?? generatedId
  const labelId = `${switchId}-label`
  const descriptionId = `${switchId}-description`
  const thumb = THUMB_CLASSES[size]

  const control = (
    <button
      type="button"
      id={switchId}
      role="switch"
      aria-checked={checked}
      aria-labelledby={labelId}
      aria-describedby={description ? descriptionId : undefined}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      className={cn(
        'relative inline-flex shrink-0 items-center rounded-[var(--radius-pill)] border transition-colors',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]',
        'disabled:cursor-not-allowed disabled:opacity-50',
        TRACK_CLASSES[size],
      )}
      style={{
        backgroundColor: checked ? 'var(--accent)' : 'var(--surface-inset)',
        borderColor: checked ? 'transparent' : 'var(--border-strong)',
      }}
    >
      <span
        aria-hidden="true"
        className={cn(
          'pointer-events-none rounded-full shadow-[var(--shadow-card)] transition-transform',
          thumb.base,
          checked ? thumb.on : thumb.off,
        )}
        style={{ backgroundColor: checked ? 'var(--accent-contrast)' : 'var(--surface-raised)' }}
      />
    </button>
  )

  return (
    <div className={cn('flex items-start gap-3', className)}>
      {control}
      <div className={cn('min-w-0', hideLabel && 'visually-hidden')}>
        {/* A <label> cannot name a <button>, so the text is a span wired up
            through aria-labelledby instead. */}
        <span id={labelId} className="block text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
          {label}
        </span>
        {description ? (
          <p id={descriptionId} className="mt-0.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
            {description}
          </p>
        ) : null}
      </div>
    </div>
  )
}
