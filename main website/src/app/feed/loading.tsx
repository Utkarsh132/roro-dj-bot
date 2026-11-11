import { Skeleton, SkeletonText } from '@/components/ui'

export default function FeedLoading() {
  return (
    <main id="main" className="shell-read py-8">
      <Skeleton shape="text" className="h-7 w-32" />
      <Skeleton shape="text" className="mt-3 h-3 w-72 max-w-full" />

      <div className="mt-5 flex gap-2">
        <Skeleton shape="pill" className="h-9 w-28" />
        <Skeleton shape="pill" className="h-9 w-28" />
      </div>

      <ul className="mt-5 flex flex-col gap-4">
        {[0, 1, 2, 3].map((index) => (
          <li
            key={index}
            className="rounded-[var(--radius-card)] border p-4"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex gap-3">
              <Skeleton shape="circle" className="size-10 shrink-0" />
              <div className="min-w-0 flex-1">
                <Skeleton shape="text" className="h-3 w-40" />
                <Skeleton shape="text" className="mt-2 h-3 w-24" />
              </div>
            </div>
            <div className="mt-3">
              <SkeletonText lines={3} />
            </div>
            <Skeleton shape="block" className="mt-3 h-16 w-full" />
          </li>
        ))}
      </ul>
    </main>
  )
}
