import { Skeleton, SkeletonText } from '@/components/ui'

export default function TracksLoading() {
  return (
    <main id="main" className="shell-mid py-8">
      <Skeleton shape="text" className="h-7 w-40" />
      <Skeleton shape="text" className="mt-3 h-3 w-[28rem] max-w-full" />

      <div className="scroll-x mt-6 flex gap-2">
        {[0, 1, 2, 3, 4, 5].map((index) => (
          <Skeleton key={index} shape="pill" className="h-7 w-24 shrink-0" />
        ))}
      </div>

      <div
        className="mt-6 rounded-[var(--radius-card)] border p-4 sm:p-5"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <Skeleton shape="text" className="h-4 w-32" />
        <div className="mt-4 grid gap-3">
          {[0, 1, 2, 3, 4, 5].map((index) => (
            <SkeletonText key={index} lines={2} />
          ))}
        </div>
      </div>
    </main>
  )
}
