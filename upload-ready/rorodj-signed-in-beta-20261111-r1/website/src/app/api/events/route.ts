import { route } from '@/lib/api'
import { getAuth } from '@/lib/auth'
import { unauthenticated } from '@/lib/errors'
import { notificationStreams } from '@/lib/notification-stream'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = route(async request => {
  const auth = await getAuth()
  if (!auth) throw unauthenticated()
  const stream = await notificationStreams.open(auth, request.signal)
  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  })
})
