'use client'

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { cn } from '@/lib/cn'

export interface DropdownMenuItem {
  id: string
  label: string
  icon?: ReactNode
  disabled?: boolean
  tone?: 'default' | 'danger'
  onSelect?: () => void
  /** Renders the item as a link. Ignored when `onSelect` is also given. */
  href?: string
}

export interface DropdownMenuProps {
  /** Accessible name for the trigger — always required, even with icon triggers. */
  label: string
  items: DropdownMenuItem[]
  /** Visible trigger contents. Falls back to the label text. */
  trigger?: ReactNode
  align?: 'start' | 'end'
  triggerClassName?: string
  className?: string
}

const ITEM_CLASSES = [
  'flex w-full items-center gap-2 px-3 py-2 text-left text-sm',
  'transition-colors outline-none',
  'hover:bg-[var(--surface-inset)] focus-visible:bg-[var(--surface-inset)]',
  'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent)]',
  'aria-disabled:pointer-events-none aria-disabled:opacity-50',
].join(' ')

export function DropdownMenu({
  label,
  items,
  trigger,
  align = 'end',
  triggerClassName,
  className,
}: DropdownMenuProps) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const itemRefs = useRef<Array<HTMLElement | null>>([])
  const menuId = useId()

  const close = useCallback((returnFocus: boolean) => {
    setOpen(false)
    // Closing by keyboard or by selecting must hand focus back to the trigger;
    // closing by an outside click must not steal it from whatever was clicked.
    if (returnFocus) triggerRef.current?.focus()
  }, [])

  const focusItemAt = useCallback(
    (index: number) => {
      const enabled = items
        .map((item, i) => ({ item, i }))
        .filter(({ item }) => !item.disabled)
      if (enabled.length === 0) return
      const wrapped = ((index % enabled.length) + enabled.length) % enabled.length
      itemRefs.current[enabled[wrapped]!.i]?.focus()
    },
    [items],
  )

  useEffect(() => {
    if (!open) return
    function handlePointerDown(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) close(false)
    }
    document.addEventListener('mousedown', handlePointerDown)
    return () => document.removeEventListener('mousedown', handlePointerDown)
  }, [open, close])

  useEffect(() => {
    if (open) focusItemAt(0)
  }, [open, focusItemAt])

  function handleTriggerKeyDown(event: React.KeyboardEvent<HTMLButtonElement>) {
    if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      setOpen(true)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setOpen(true)
    }
  }

  function handleMenuKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const enabledIndexes = items.map((item, i) => (item.disabled ? -1 : i)).filter((i) => i >= 0)
    const current = enabledIndexes.indexOf(
      itemRefs.current.findIndex((node) => node === document.activeElement),
    )

    if (event.key === 'Escape') {
      event.preventDefault()
      close(true)
    } else if (event.key === 'Tab') {
      close(false)
    } else if (event.key === 'ArrowDown') {
      event.preventDefault()
      focusItemAt(current + 1)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      focusItemAt(current - 1)
    } else if (event.key === 'Home') {
      event.preventDefault()
      focusItemAt(0)
    } else if (event.key === 'End') {
      event.preventDefault()
      focusItemAt(enabledIndexes.length - 1)
    }
  }

  return (
    <div ref={rootRef} className={cn('relative inline-block', className)}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={trigger ? label : undefined}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={handleTriggerKeyDown}
        className={cn(
          'inline-flex h-10 items-center gap-2 rounded-[var(--radius-control)] border px-3 text-sm font-medium',
          'transition-colors hover:bg-[var(--surface-inset)]',
          'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]',
          triggerClassName,
        )}
        style={{
          backgroundColor: 'var(--surface-raised)',
          borderColor: 'var(--border-strong)',
          color: 'var(--text-primary)',
        }}
      >
        {trigger ?? label}
      </button>

      {open ? (
        <div
          id={menuId}
          role="menu"
          aria-label={label}
          onKeyDown={handleMenuKeyDown}
          className={cn(
            'absolute z-40 mt-1 min-w-52 overflow-hidden py-1',
            'rounded-[var(--radius-control)] border shadow-[var(--shadow-overlay)]',
            align === 'end' ? 'right-0' : 'left-0',
          )}
          style={{
            backgroundColor: 'var(--surface-overlay)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--text-primary)',
          }}
        >
          {items.map((item, index) => {
            const colour = item.tone === 'danger' ? 'var(--color-danger-500)' : 'var(--text-primary)'
            const contents = (
              <>
                {item.icon ? (
                  <span aria-hidden="true" className="shrink-0">
                    {item.icon}
                  </span>
                ) : null}
                <span className="min-w-0 truncate">{item.label}</span>
              </>
            )

            if (item.href && !item.onSelect) {
              return (
                <a
                  key={item.id}
                  ref={(node) => {
                    itemRefs.current[index] = node
                  }}
                  href={item.disabled ? undefined : item.href}
                  role="menuitem"
                  aria-disabled={item.disabled || undefined}
                  tabIndex={-1}
                  onClick={() => close(false)}
                  className={ITEM_CLASSES}
                  style={{ color: colour }}
                >
                  {contents}
                </a>
              )
            }

            return (
              <button
                key={item.id}
                ref={(node) => {
                  itemRefs.current[index] = node
                }}
                type="button"
                role="menuitem"
                tabIndex={-1}
                disabled={item.disabled}
                aria-disabled={item.disabled || undefined}
                onClick={() => {
                  item.onSelect?.()
                  close(true)
                }}
                className={ITEM_CLASSES}
                style={{ color: colour }}
              >
                {contents}
              </button>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}

export function DropdownMenuSeparator() {
  return (
    <div
      role="separator"
      className="my-1 h-px"
      style={{ backgroundColor: 'var(--border-subtle)' }}
    />
  )
}
