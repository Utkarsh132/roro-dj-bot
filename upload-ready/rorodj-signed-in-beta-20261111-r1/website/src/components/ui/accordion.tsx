'use client'

import { useId, useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { cn } from '@/lib/cn'

export interface AccordionItem {
  id: string
  title: ReactNode
  content: ReactNode
  /** Secondary line under the title — a count, a status, a price. */
  meta?: ReactNode
  disabled?: boolean
}

export interface AccordionProps {
  items: AccordionItem[]
  /** Allows several sections open at once. */
  multiple?: boolean
  defaultOpenIds?: string[]
  /** Controlled open set. Provide `onOpenChange` alongside it. */
  openIds?: string[]
  onOpenChange?: (openIds: string[]) => void
  className?: string
}

export function Accordion({
  items,
  multiple = false,
  defaultOpenIds,
  openIds,
  onOpenChange,
  className,
}: AccordionProps) {
  const [internal, setInternal] = useState<string[]>(defaultOpenIds ?? [])
  const open = openIds ?? internal
  const baseId = useId()

  function toggle(id: string) {
    const isOpen = open.includes(id)
    const next = isOpen
      ? open.filter((value) => value !== id)
      : multiple
        ? [...open, id]
        : [id]
    if (openIds === undefined) setInternal(next)
    onOpenChange?.(next)
  }

  return (
    <div
      className={cn('divide-y overflow-hidden rounded-[var(--radius-card)] border', className)}
      style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
    >
      {items.map((item) => {
        const isOpen = open.includes(item.id)
        const headerId = `${baseId}-header-${item.id}`
        const regionId = `${baseId}-region-${item.id}`

        return (
          <div key={item.id} style={{ borderColor: 'var(--border-subtle)' }}>
            <h3>
              <button
                type="button"
                id={headerId}
                aria-expanded={isOpen}
                aria-controls={regionId}
                disabled={item.disabled}
                onClick={() => toggle(item.id)}
                className={cn(
                  'flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left',
                  'transition-colors hover:bg-[var(--surface-inset)]',
                  'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent)]',
                  'disabled:pointer-events-none disabled:opacity-50',
                )}
              >
                <span className="min-w-0">
                  <span
                    className="block text-sm font-semibold"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    {item.title}
                  </span>
                  {item.meta ? (
                    <span className="mt-0.5 block text-xs" style={{ color: 'var(--text-secondary)' }}>
                      {item.meta}
                    </span>
                  ) : null}
                </span>
                <ChevronDown
                  aria-hidden="true"
                  className={cn('size-4 shrink-0 transition-transform', isOpen && 'rotate-180')}
                  style={{ color: 'var(--text-muted)' }}
                />
              </button>
            </h3>
            {/* Kept mounted so component state inside a section (a half-filled
                form, a scroll position) survives collapsing; `hidden` takes it
                out of both the render and the accessibility tree. */}
            <div
              id={regionId}
              role="region"
              aria-labelledby={headerId}
              hidden={!isOpen}
              className="px-4 pb-4 text-sm"
              style={{ color: 'var(--text-secondary)' }}
            >
              {item.content}
            </div>
          </div>
        )
      })}
    </div>
  )
}
