import { Skeleton, SkeletonText } from '@/components/ui'

export default function DashboardLoading() {
  return (
    <main id="main" className="shell-wide py-8">
      <Skeleton shape="text" className="h-7 w-40" />
      <Skeleton shape="text" className="mt-3 h-3 w-96 max-w-full" />

      <div className="scroll-x mt-6 flex gap-2">
        {[0, 1, 2, 3, 4].map((index) => (
          <Skeleton key={index} shape="pill" className="h-7 w-24 shrink-0" />
        ))}
      </div>

      <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
        {[0, 1, 2, 3, 4, 5, 6, 7].map((index) => (
          <div
            key={index}
            className="rounded-[var(--radius-card)] border p-4"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <SkeletonText lines={2} />
          </div>
        ))}
      </div>

      <div className="mt-6 grid gap-4 xl:grid-cols-2">
        {[0, 1].map((index) => (
          <div
            key={index}
            className="rounded-[var(--radius-card)] border p-4"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <Skeleton shape="text" className="h-4 w-40" />
            <Skeleton shape="block" className="mt-4 h-56 w-full" />
          </div>
        ))}
      </div>
    </main>
  )
}
