import { Skeleton, SkeletonText } from '@/components/ui'

export default function NewTrackLoading() {
  return (
    <main id="main" className="shell-mid py-8">
      <Skeleton shape="text" className="h-7 w-48" />
      <Skeleton shape="text" className="mt-3 h-3 w-[32rem] max-w-full" />

      <div className="scroll-x mt-6 flex gap-2">
        {[0, 1, 2, 3, 4].map((index) => (
          <Skeleton key={index} shape="pill" className="h-7 w-28 shrink-0" />
        ))}
      </div>

      <div
        className="mt-6 rounded-[var(--radius-card)] border p-4 sm:p-6"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <Skeleton shape="text" className="h-4 w-24" />
        <SkeletonText className="mt-2" lines={2} />
        <Skeleton shape="block" className="mt-5 h-40 w-full" />
      </div>
    </main>
  )
}
