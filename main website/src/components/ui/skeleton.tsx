import { cn } from '@/lib/cn'

export type SkeletonShape = 'text' | 'block' | 'circle' | 'pill'

export interface SkeletonProps {
  shape?: SkeletonShape
  className?: string
  /** Inline width/height for shapes that cannot be expressed with classes. */
  width?: string | number
  height?: string | number
}

const SHAPE_CLASSES: Record<SkeletonShape, string> = {
  text: 'h-3 rounded-[var(--radius-pill)]',
  block: 'rounded-[var(--radius-card)]',
  circle: 'rounded-full',
  pill: 'rounded-[var(--radius-pill)]',
}

/**
 * Placeholders are `aria-hidden`; the loading state itself should be announced
 * once by the container (`aria-busy`) rather than by every grey bar.
 */
export function Skeleton({ shape = 'block', className, width, height }: SkeletonProps) {
  return (
    <div
      aria-hidden="true"
      className={cn('skeleton', SHAPE_CLASSES[shape], className)}
      style={{ width, height }}
    />
  )
}

export interface SkeletonTextProps {
  lines?: number
  className?: string
}

export function SkeletonText({ lines = 3, className }: SkeletonTextProps) {
  return (
    <div className={cn('flex flex-col gap-2', className)} aria-hidden="true">
      {Array.from({ length: lines }, (_, index) => (
        <Skeleton
          key={index}
          shape="text"
          // The last line is short so the block reads as prose, not a table.
          className={index === lines - 1 ? 'w-2/3' : 'w-full'}
        />
      ))}
    </div>
  )
}
