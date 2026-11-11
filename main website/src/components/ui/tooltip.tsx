'use client'

import {
  cloneElement,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react'
import { cn } from '@/lib/cn'

export type TooltipSide = 'top' | 'bottom' | 'left' | 'right'

export interface TooltipProps {
  content: ReactNode
  /** A single focusable element — it receives `aria-describedby`. */
  children: ReactElement<{ 'aria-describedby'?: string }>
  side?: TooltipSide
  /** Hover open delay in ms. Keyboard focus always opens immediately. */
  delay?: number
  className?: string
}

const SIDE_CLASSES: Record<TooltipSide, string> = {
  top: 'bottom-full left-1/2 -translate-x-1/2 mb-2',
  bottom: 'top-full left-1/2 -translate-x-1/2 mt-2',
  left: 'right-full top-1/2 -translate-y-1/2 mr-2',
  right: 'left-full top-1/2 -translate-y-1/2 ml-2',
}

export function Tooltip({ content, children, side = 'top', delay = 250, className }: TooltipProps) {
  const [open, setOpen] = useState(false)
  const timer = useRef<number | null>(null)
  const id = useId()

  const clearTimer = useCallback(() => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current)
      timer.current = null
    }
  }, [])

  useEffect(() => clearTimer, [clearTimer])

  const show = useCallback(
    (immediate: boolean) => {
      clearTimer()
      if (immediate || delay <= 0) {
        setOpen(true)
        return
      }
      timer.current = window.setTimeout(() => setOpen(true), delay)
    },
    [clearTimer, delay],
  )

  const hide = useCallback(() => {
    clearTimer()
    setOpen(false)
  }, [clearTimer])

  return (
    <span
      className="relative inline-flex"
      onMouseEnter={() => show(false)}
      onMouseLeave={hide}
      onFocus={() => show(true)}
      onBlur={hide}
      onKeyDown={(event) => {
        if (event.key === 'Escape') hide()
      }}
    >
      {cloneElement(children, { 'aria-describedby': id })}
      {/*
        The tooltip node stays mounted and only swaps between visually-hidden
        and visible. Keeping it in the DOM means `aria-describedby` always
        resolves, so the description is available to screen readers that never
        trigger the hover state.
      */}
      <span
        id={id}
        role="tooltip"
        className={
          open
            ? cn(
                'absolute z-50 w-max max-w-64 rounded-[var(--radius-control)] border px-2.5 py-1.5',
                'text-xs leading-snug shadow-[var(--shadow-overlay)] pointer-events-none',
                SIDE_CLASSES[side],
                className,
              )
            : 'visually-hidden'
        }
        style={
          open
            ? {
                backgroundColor: 'var(--surface-overlay)',
                borderColor: 'var(--border-strong)',
                color: 'var(--text-primary)',
              }
            : undefined
        }
      >
        {content}
      </span>
    </span>
  )
}
