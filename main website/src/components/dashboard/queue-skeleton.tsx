import { Skeleton, SkeletonText } from '@/components/ui'

/** Shared loading shape for the queue-style pages in admin. */
export function QueueSkeleton({ rows = 8 }: { rows?: number }) {
  return (
    <main id="main" className="shell-wide py-8">
      <Skeleton shape="text" className="h-7 w-48" />
      <Skeleton shape="text" className="mt-3 h-3 w-96 max-w-full" />

      <div className="scroll-x mt-6 flex gap-2">
        {[0, 1, 2, 3].map((index) => (
          <Skeleton key={index} shape="pill" className="h-7 w-28 shrink-0" />
        ))}
      </div>

      <div className="mt-6 rounded-[var(--radius-card)] border p-4" style={{ borderColor: 'var(--border-subtle)' }}>
        <Skeleton shape="text" className="h-4 w-36" />
        <div className="mt-4 grid gap-3">
          {Array.from({ length: rows }, (_, index) => (
            <SkeletonText key={index} lines={1} />
          ))}
        </div>
      </div>
    </main>
  )
}

/** Shared loading shape for the detail pages in admin. */
export function DetailSkeleton() {
  return (
    <main id="main" className="shell-wide py-8">
      <Skeleton shape="text" className="h-7 w-56" />
      <Skeleton shape="text" className="mt-3 h-3 w-80 max-w-full" />

      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        {[0, 1, 2, 3].map((index) => (
          <div key={index} className="rounded-[var(--radius-card)] border p-4" style={{ borderColor: 'var(--border-subtle)' }}>
            <Skeleton shape="text" className="h-4 w-32" />
            <div className="mt-4">
              <SkeletonText lines={5} />
            </div>
          </div>
        ))}
      </div>
    </main>
  )
}
