import { Skeleton, SkeletonText } from '@/components/ui'

export default function OrderDetailLoading() {
  return (
    <main id="main" className="shell-mid py-8">
      <Skeleton shape="text" className="h-7 w-56" />
      <Skeleton shape="text" className="mt-3 h-3 w-80 max-w-full" />

      <div className="mt-6 grid gap-4 lg:grid-cols-[2fr_1fr]">
        <div className="rounded-[var(--radius-card)] border p-4" style={{ borderColor: 'var(--border-subtle)' }}>
          <Skeleton shape="text" className="h-4 w-28" />
          <div className="mt-4 grid gap-3">
            {[0, 1, 2].map((index) => (
              <SkeletonText key={index} lines={2} />
            ))}
          </div>
        </div>
        <div className="grid gap-4">
          {[0, 1].map((index) => (
            <div key={index} className="rounded-[var(--radius-card)] border p-4" style={{ borderColor: 'var(--border-subtle)' }}>
              <SkeletonText lines={4} />
            </div>
          ))}
        </div>
      </div>
    </main>
  )
}
