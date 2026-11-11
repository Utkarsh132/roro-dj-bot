import { Skeleton, SkeletonText } from '@/components/ui'

export default function NewServiceLoading() {
  return (
    <main id="main" className="shell-mid py-8">
      <Skeleton shape="text" className="h-7 w-44" />
      <Skeleton shape="text" className="mt-3 h-3 w-[34rem] max-w-full" />

      <div
        className="mt-6 rounded-[var(--radius-card)] border p-4 sm:p-6"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <Skeleton shape="text" className="h-4 w-40" />
        <div className="mt-5 grid gap-4 sm:grid-cols-2">
          {[0, 1, 2, 3].map((index) => (
            <SkeletonText key={index} lines={2} />
          ))}
        </div>
      </div>

      <div
        className="mt-6 rounded-[var(--radius-card)] border p-4 sm:p-6"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <Skeleton shape="text" className="h-4 w-28" />
        <Skeleton shape="block" className="mt-5 h-32 w-full" />
      </div>
    </main>
  )
}
