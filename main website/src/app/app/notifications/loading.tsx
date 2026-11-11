import { Skeleton, SkeletonText } from '@/components/ui'

export default function NotificationsLoading() {
  return (
    <main id="main" className="shell-read py-8">
      <Skeleton shape="text" className="h-7 w-52" />
      <Skeleton shape="text" className="mt-3 h-3 w-64 max-w-full" />

      <div className="scroll-x mt-5 flex gap-2">
        {[0, 1, 2, 3, 4, 5].map((index) => (
          <Skeleton key={index} shape="pill" className="h-7 w-24 shrink-0" />
        ))}
      </div>

      <div className="mt-6 flex flex-col gap-6">
        {[0, 1].map((section) => (
          <div key={section}>
            <Skeleton shape="text" className="h-3 w-24" />
            <ul
              className="mt-2 overflow-hidden rounded-[var(--radius-card)] border"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              {[0, 1, 2].map((index) => (
                <li
                  key={index}
                  className="border-b px-4 py-3 last:border-b-0"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <SkeletonText lines={2} />
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </main>
  )
}
