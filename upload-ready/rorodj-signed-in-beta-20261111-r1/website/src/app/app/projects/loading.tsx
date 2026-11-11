import { Skeleton, SkeletonText } from '@/components/ui'

export default function ProjectsLoading() {
  return (
    <main id="main" className="shell-mid py-8">
      <Skeleton shape="text" className="h-7 w-40" />
      <Skeleton shape="text" className="mt-3 h-3 w-80 max-w-full" />

      <div className="mt-5 flex gap-2">
        {[0, 1, 2].map((index) => (
          <Skeleton key={index} shape="pill" className="h-9 w-32" />
        ))}
      </div>

      <ul className="mt-5 flex flex-col gap-3">
        {[0, 1, 2, 3].map((index) => (
          <li
            key={index}
            className="rounded-[var(--radius-card)] border p-4"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <Skeleton shape="text" className="h-3 w-24" />
                <Skeleton shape="text" className="mt-2 h-4 w-56 max-w-full" />
              </div>
              <Skeleton shape="pill" className="h-6 w-20" />
            </div>
            <div className="mt-3">
              <SkeletonText lines={2} />
            </div>
          </li>
        ))}
      </ul>
    </main>
  )
}
