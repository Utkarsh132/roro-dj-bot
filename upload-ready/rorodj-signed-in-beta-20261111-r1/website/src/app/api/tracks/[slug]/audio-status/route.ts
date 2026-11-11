import { json, route } from '@/lib/api'
import { requireUser } from '@/lib/auth'
import { db } from '@/lib/db'
import { notFound } from '@/lib/errors'

export const dynamic = 'force-dynamic'
export const GET = route<{ slug: string }>(async (_request, context) => {
  const actor = await requireUser()
  const { slug } = await context.params
  const track = await db.track.findFirst({ where: { slug, producerId: actor.id, deletedAt: null },
    select: { id: true, audioVersion: true, status: true, masterAssetId: true, previewAssetId: true } })
  if (!track) throw notFound('Track not found.')
  const job = await db.jobRecord.findUnique({ where: { id: `audio-${track.id}-${track.audioVersion}` },
    select: { status: true } })
  return json({ audioVersion: track.audioVersion, status: job?.status ?? 'UNKNOWN',
    ready: job?.status === 'SUCCEEDED' && Boolean(track.previewAssetId),
    message: job?.status === 'DEAD' ? 'The audio could not be processed. Your uploaded file is saved; retry from your track draft.' : null })
})
