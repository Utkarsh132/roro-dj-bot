import { Skeleton, SkeletonText } from '@/components/ui'

export default function MessagesLoading() {
  return (
    <div className="p-4">
      <div className="flex items-center gap-3">
        <Skeleton shape="circle" className="size-10" />
        <div className="min-w-0 flex-1">
          <Skeleton shape="text" className="h-3 w-40" />
          <Skeleton shape="text" className="mt-2 h-3 w-24" />
        </div>
      </div>
      <div className="mt-6 flex flex-col gap-4">
        {[0, 1, 2, 3].map((index) => (
          <div key={index} className={index % 2 === 0 ? 'max-w-[70%]' : 'ml-auto max-w-[70%]'}>
            <SkeletonText lines={2} />
          </div>
        ))}
      </div>
    </div>
  )
}
