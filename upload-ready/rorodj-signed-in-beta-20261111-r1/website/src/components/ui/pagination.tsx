import { ChevronLeft, ChevronRight } from 'lucide-react'
import { cn } from '@/lib/cn'

export interface PaginationProps {
  /** 1-based. */
  page: number
  pageCount: number
  onPageChange: (page: number) => void
  /** Pages shown either side of the current one before collapsing to an ellipsis. */
  siblingCount?: number
  label?: string
  className?: string
}

type PageSlot = number | 'gap-start' | 'gap-end'

/** Window of page numbers around the current page, with gaps where pages were elided. */
function buildSlots(page: number, pageCount: number, siblingCount: number): PageSlot[] {
  const totalSlots = siblingCount * 2 + 5
  if (pageCount <= totalSlots) {
    return Array.from({ length: pageCount }, (_, index) => index + 1)
  }

  const left = Math.max(page - siblingCount, 2)
  const right = Math.min(page + siblingCount, pageCount - 1)
  const slots: PageSlot[] = [1]

  if (left > 2) slots.push('gap-start')
  for (let value = left; value <= right; value += 1) slots.push(value)
  if (right < pageCount - 1) slots.push('gap-end')
  slots.push(pageCount)

  return slots
}

const STEP_CLASSES = [
  'inline-flex size-9 items-center justify-center rounded-[var(--radius-control)] border',
  'transition-colors hover:bg-[var(--surface-inset)]',
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]',
  'disabled:pointer-events-none disabled:opacity-40',
].join(' ')

export function Pagination({
  page,
  pageCount,
  onPageChange,
  siblingCount = 1,
  label = 'Pagination',
  className,
}: PaginationProps) {
  if (pageCount <= 1) return null

  const current = Math.min(Math.max(page, 1), pageCount)
  const slots = buildSlots(current, pageCount, siblingCount)

  return (
    <nav aria-label={label} className={cn('flex items-center justify-center gap-1', className)}>
      <button
        type="button"
        onClick={() => onPageChange(current - 1)}
        disabled={current <= 1}
        aria-label="Previous page"
        className={STEP_CLASSES}
        style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
      >
        <ChevronLeft className="size-4" aria-hidden="true" />
      </button>

      {slots.map((slot) =>
        typeof slot === 'number' ? (
          <button
            key={slot}
            type="button"
            onClick={() => onPageChange(slot)}
            aria-label={`Page ${slot}`}
            aria-current={slot === current ? 'page' : undefined}
            className={cn(
              'inline-flex h-9 min-w-9 items-center justify-center rounded-[var(--radius-control)] border px-2 text-sm',
              'transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]',
              slot !== current && 'hover:bg-[var(--surface-inset)]',
            )}
            style={
              slot === current
                ? {
                    backgroundColor: 'var(--accent)',
                    borderColor: 'transparent',
                    color: 'var(--accent-contrast)',
                    fontWeight: 600,
                  }
                : { borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }
            }
          >
            {slot}
          </button>
        ) : (
          <span
            key={slot}
            aria-hidden="true"
            className="inline-flex h-9 w-6 items-center justify-center text-sm"
            style={{ color: 'var(--text-muted)' }}
          >
            &hellip;
          </span>
        ),
      )}

      <button
        type="button"
        onClick={() => onPageChange(current + 1)}
        disabled={current >= pageCount}
        aria-label="Next page"
        className={STEP_CLASSES}
        style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
      >
        <ChevronRight className="size-4" aria-hidden="true" />
      </button>
    </nav>
  )
}
