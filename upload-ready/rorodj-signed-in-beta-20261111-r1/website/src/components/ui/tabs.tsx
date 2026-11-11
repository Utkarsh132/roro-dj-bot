'use client'

import { useId, useRef, useState, type ReactNode } from 'react'
import { cn } from '@/lib/cn'

export type TabsVariant = 'underline' | 'pill'

export interface TabItem {
  id: string
  label: ReactNode
  icon?: ReactNode
  badge?: ReactNode
  disabled?: boolean
  /** Rendered inside the matching tabpanel. Omit to lay panels out yourself. */
  content?: ReactNode
}

export interface TabsProps {
  items: TabItem[]
  /** Accessible name for the tab list. */
  label: string
  /** Controlled selection. Omit and use `defaultValue` for local state. */
  value?: string
  defaultValue?: string
  onValueChange?: (id: string) => void
  variant?: TabsVariant
  className?: string
  listClassName?: string
}

export function Tabs({
  items,
  label,
  value,
  defaultValue,
  onValueChange,
  variant = 'underline',
  className,
  listClassName,
}: TabsProps) {
  const firstEnabled = items.find((item) => !item.disabled)?.id ?? items[0]?.id ?? ''
  const [internal, setInternal] = useState(defaultValue ?? firstEnabled)
  const active = value ?? internal
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])
  const baseId = useId()

  const tabId = (id: string) => `${baseId}-tab-${id}`
  const panelId = (id: string) => `${baseId}-panel-${id}`

  function select(id: string) {
    if (value === undefined) setInternal(id)
    onValueChange?.(id)
  }

  // Arrow keys move selection immediately (automatic activation), which is the
  // expected pattern when panels are cheap client-side renders.
  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const enabled = items.filter((item) => !item.disabled)
    if (enabled.length === 0) return
    const currentIndex = enabled.findIndex((item) => item.id === active)

    let nextIndex: number | null = null
    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % enabled.length
    else if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + enabled.length) % enabled.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = enabled.length - 1
    if (nextIndex === null) return

    event.preventDefault()
    const next = enabled[nextIndex]!
    select(next.id)
    tabRefs.current[items.findIndex((item) => item.id === next.id)]?.focus()
  }

  const hasPanels = items.some((item) => item.content !== undefined)

  return (
    <div className={className}>
      <div
        role="tablist"
        aria-label={label}
        onKeyDown={handleKeyDown}
        className={cn(
          'scroll-x flex items-center gap-1',
          variant === 'underline' && 'border-b',
          variant === 'pill' && 'rounded-[var(--radius-pill)] p-1',
          listClassName,
        )}
        style={
          variant === 'underline'
            ? { borderColor: 'var(--border-subtle)' }
            : { backgroundColor: 'var(--surface-inset)' }
        }
      >
        {items.map((item, index) => {
          const selected = item.id === active
          return (
            <button
              key={item.id}
              ref={(node) => {
                tabRefs.current[index] = node
              }}
              type="button"
              role="tab"
              id={tabId(item.id)}
              aria-selected={selected}
              aria-controls={hasPanels ? panelId(item.id) : undefined}
              // Roving tabindex: only the selected tab is a tab stop.
              tabIndex={selected ? 0 : -1}
              disabled={item.disabled}
              onClick={() => select(item.id)}
              className={cn(
                'inline-flex shrink-0 items-center gap-2 whitespace-nowrap text-sm font-medium',
                'transition-colors',
                'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]',
                'disabled:pointer-events-none disabled:opacity-50',
                variant === 'underline' && 'h-10 border-b-2 px-3 -mb-px',
                variant === 'pill' && 'h-8 rounded-[var(--radius-pill)] px-3',
              )}
              style={
                variant === 'underline'
                  ? {
                      borderBottomColor: selected ? 'var(--accent)' : 'transparent',
                      color: selected ? 'var(--text-primary)' : 'var(--text-secondary)',
                    }
                  : {
                      backgroundColor: selected ? 'var(--surface-raised)' : 'transparent',
                      color: selected ? 'var(--text-primary)' : 'var(--text-secondary)',
                    }
              }
            >
              {item.icon ? (
                <span aria-hidden="true" className="shrink-0">
                  {item.icon}
                </span>
              ) : null}
              {item.label}
              {item.badge ? <span className="shrink-0">{item.badge}</span> : null}
            </button>
          )
        })}
      </div>

      {hasPanels
        ? items.map((item) =>
            item.content === undefined ? null : (
              <div
                key={item.id}
                role="tabpanel"
                id={panelId(item.id)}
                aria-labelledby={tabId(item.id)}
                hidden={item.id !== active}
                tabIndex={0}
                className="pt-4 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
              >
                {item.content}
              </div>
            ),
          )
        : null}
    </div>
  )
}
