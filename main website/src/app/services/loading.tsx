import { Skeleton, SkeletonText } from '@/components/ui'

export default function ServicesLoading() {
  return (
    <main id="main" className="shell-wide py-8">
      <Skeleton shape="text" className="h-7 w-40" />
      <Skeleton shape="text" className="mt-3 h-3 w-96 max-w-full" />

      <div className="scroll-x mt-6 flex gap-2">
        {[0, 1, 2, 3, 4].map((index) => (
          <Skeleton key={index} shape="pill" className="h-7 w-28 shrink-0" />
        ))}
      </div>

      <ul className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
        {[0, 1, 2, 3, 4, 5].map((index) => (
          <li
            key={index}
            className="overflow-hidden rounded-[var(--radius-card)] border"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <Skeleton shape="block" className="aspect-[16/9] w-full rounded-none" />
            <div className="p-4">
              <SkeletonText lines={3} />
              <div className="mt-4 flex items-center gap-2">
                <Skeleton shape="circle" className="size-8" />
                <Skeleton shape="text" className="h-3 w-28" />
              </div>
            </div>
          </li>
        ))}
      </ul>
    </main>
  )
}
