'use client'

import { useId } from 'react'
import { cn } from '@/lib/cn'

export interface SliderProps {
  label: string
  value: number
  onValueChange: (value: number) => void
  min?: number
  max?: number
  step?: number
  disabled?: boolean
  /** Hides the visible label but keeps it as the accessible name. */
  hideLabel?: boolean
  /** Turns the raw number into the readout and `aria-valuetext`. */
  formatValue?: (value: number) => string
  showValue?: boolean
  hint?: string
  id?: string
  className?: string
}

/**
 * Built on `<input type="range">` rather than a div-and-pointer-events widget:
 * keyboard stepping, page-up/down, RTL and touch behaviour all come for free
 * and match the platform. Only the paint is custom.
 */
export function Slider({
  label,
  value,
  onValueChange,
  min = 0,
  max = 100,
  step = 1,
  disabled = false,
  hideLabel = false,
  formatValue,
  showValue = true,
  hint,
  id,
  className,
}: SliderProps) {
  const generatedId = useId()
  const inputId = id ?? generatedId
  const hintId = `${inputId}-hint`
  const readout = formatValue ? formatValue(value) : String(value)
  const percent = max === min ? 0 : ((value - min) / (max - min)) * 100

  return (
    <div className={cn('w-full', className)}>
      <div className="flex items-baseline justify-between gap-3">
        <label
          htmlFor={inputId}
          className={hideLabel ? 'visually-hidden' : 'text-sm font-medium'}
          style={hideLabel ? undefined : { color: 'var(--text-primary)' }}
        >
          {label}
        </label>
        {showValue ? (
          // The readout duplicates the input's own value; screen readers get it
          // from `aria-valuetext`, so this copy is decorative.
          <span
            aria-hidden="true"
            className="font-mono text-xs tabular-nums"
            style={{ color: 'var(--text-secondary)' }}
          >
            {readout}
          </span>
        ) : null}
      </div>

      <input
        id={inputId}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        aria-valuetext={formatValue ? readout : undefined}
        aria-describedby={hint ? hintId : undefined}
        onChange={(event) => onValueChange(Number(event.target.value))}
        className={cn(
          'mt-2 h-6 w-full cursor-pointer appearance-none bg-transparent outline-none',
          'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]',
          'disabled:cursor-not-allowed disabled:opacity-50',
          // The filled track is painted as the element background (see style
          // below), so both pseudo-tracks stay transparent.
          '[&::-webkit-slider-runnable-track]:h-1.5 [&::-webkit-slider-runnable-track]:bg-transparent',
          '[&::-webkit-slider-thumb]:-mt-[0.3125rem] [&::-webkit-slider-thumb]:size-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-[var(--surface-raised)] [&::-webkit-slider-thumb]:bg-[var(--accent)]',
          '[&::-moz-range-track]:h-1.5 [&::-moz-range-track]:bg-transparent',
          '[&::-moz-range-thumb]:size-4 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-[var(--surface-raised)] [&::-moz-range-thumb]:bg-[var(--accent)]',
        )}
        style={{
          backgroundImage: `linear-gradient(to right, var(--accent) ${percent}%, var(--waveform-track) ${percent}%)`,
          backgroundSize: '100% 0.375rem',
          backgroundPosition: 'center',
          backgroundRepeat: 'no-repeat',
        }}
      />

      {hint ? (
        <p id={hintId} className="mt-1.5 text-xs" style={{ color: 'var(--text-muted)' }}>
          {hint}
        </p>
      ) : null}
    </div>
  )
}
