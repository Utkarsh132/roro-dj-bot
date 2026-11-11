import { Skeleton, SkeletonText } from '@/components/ui'

export default function LibraryLoading() {
  return (
    <main id="main" className="shell-mid py-8">
      <Skeleton shape="text" className="h-7 w-44" />
      <Skeleton shape="text" className="mt-3 h-3 w-80 max-w-full" />

      <div className="mt-6 flex gap-2">
        <Skeleton shape="block" className="h-10 w-full max-w-sm" />
        <Skeleton shape="block" className="h-10 w-24 shrink-0" />
      </div>

      <div className="scroll-x mt-4 flex gap-2">
        {[0, 1, 2, 3, 4].map((index) => (
          <Skeleton key={index} shape="pill" className="h-7 w-28 shrink-0" />
        ))}
      </div>

      <ul className="mt-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {[0, 1, 2, 3, 4, 5].map((index) => (
          <li
            key={index}
            className="flex gap-3 rounded-[var(--radius-card)] border p-3"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <Skeleton shape="block" className="size-14 shrink-0" />
            <div className="min-w-0 flex-1">
              <SkeletonText lines={3} />
            </div>
          </li>
        ))}
      </ul>
    </main>
  )
}
