import { Skeleton, SkeletonText } from '@/components/ui'

export default function CheckoutLoading() {
  return (
    <main id="main" className="shell-mid py-8">
      <Skeleton shape="text" className="h-7 w-40" />
      <Skeleton shape="text" className="mt-3 h-3 w-80 max-w-full" />

      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
        <div className="flex min-w-0 flex-col gap-3">
          {[0, 1].map((index) => (
            <div
              key={index}
              className="flex gap-3 rounded-[var(--radius-card)] border p-3 sm:gap-4 sm:p-4"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <Skeleton shape="block" className="size-16 shrink-0 sm:size-20" />
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <SkeletonText lines={2} />
              </div>
            </div>
          ))}
        </div>

        <div
          className="flex flex-col gap-3 rounded-[var(--radius-card)] border p-4 sm:p-5"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <Skeleton shape="text" className="h-4 w-32" />
          <SkeletonText lines={3} />
          <Skeleton shape="block" className="h-10 w-full" />
          <Skeleton shape="block" className="h-10 w-full" />
          <Skeleton shape="block" className="h-12 w-full" />
        </div>
      </div>
    </main>
  )
}
