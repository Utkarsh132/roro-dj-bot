import { Skeleton, SkeletonText } from '@/components/ui'

export default function OrdersLoading() {
  return (
    <main id="main" className="shell-wide py-8">
      <Skeleton shape="text" className="h-7 w-32" />
      <Skeleton shape="text" className="mt-3 h-3 w-96 max-w-full" />

      <div className="scroll-x mt-6 flex gap-2">
        {[0, 1, 2, 3].map((index) => (
          <Skeleton key={index} shape="pill" className="h-7 w-28 shrink-0" />
        ))}
      </div>

      <div className="mt-6 rounded-[var(--radius-card)] border p-4" style={{ borderColor: 'var(--border-subtle)' }}>
        <Skeleton shape="text" className="h-4 w-40" />
        <div className="mt-4 grid gap-3">
          {[0, 1, 2, 3, 4].map((index) => (
            <SkeletonText key={index} lines={1} />
          ))}
        </div>
      </div>
    </main>
  )
}
