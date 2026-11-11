import 'server-only'
import type { SessionUser } from '@/lib/auth'
import { db, type DbClient } from '@/lib/db'

/**
 * Getting started.
 *
 * A new account lands on a marketplace full of other people's work with no
 * indication of what to do first. This turns that into a short, ordered list
 * of things that actually change something.
 *
 * ## Every item is measured, never remembered
 *
 * There is no `hasUploadedTrack` column anywhere. Each step is a live count
 * against the thing it describes — a track row, a connection row, a message
 * row. That matters more than it looks:
 *
 *   - A stored flag drifts. Delete your only track and a flag still says you
 *     uploaded one; the count says you have none, which is true.
 *   - A flag can be set by the wrong code path. A count cannot be set at all.
 *   - Someone who did the thing before this feature existed is already done,
 *     with no backfill.
 *
 * The cost is one small query per visit, which is the right trade for a
 * checklist that cannot lie.
 *
 * This rule also decides what is NOT here. "Try the lyric lab" was written and
 * removed: the lyric service deliberately does not store what people paste into
 * it, so there is nothing to count, and a step that can never tick is worse
 * than no step — it leaves a checklist permanently at eleven of twelve. The
 * lyric lab is linked from the navigation instead.
 *
 * ## The lists differ because the jobs differ
 *
 * A producer's first week is upload, price, list a service, get found. An
 * artist's is find something, save it, talk to whoever made it. Showing a
 * producer's checklist to an artist is how onboarding ends up feeling like
 * somebody else's product.
 */

export interface OnboardingStep {
  key: string
  title: string
  /** Why it is worth doing, in the reader's terms — not what it does. */
  body: string
  href: string
  cta: string
  done: boolean
}

export interface OnboardingState {
  steps: OnboardingStep[]
  doneCount: number
  total: number
  /** True once everything is done, so the caller can stop rendering it. */
  complete: boolean
}

export async function getOnboarding(
  actor: SessionUser,
  client: DbClient = db,
): Promise<OnboardingState> {
  const sellsThings = actor.role === 'PRODUCER' || actor.role === 'BOTH'

  // One round trip for the whole checklist.
  const [
    profile,
    trackCount,
    priced,
    serviceCount,
    savedCount,
    followCount,
    connectionCount,
    messageCount,
    licenceCount,
  ] =
    await Promise.all([
      client.profile.findUnique({
        where: { userId: actor.id },
        select: { avatarAssetId: true, bio: true, musicRoles: true, genres: true },
      }),
      client.track.count({ where: { producerId: actor.id, deletedAt: null } }),
      client.trackLicenceOption.count({
        where: { track: { producerId: actor.id, deletedAt: null }, isActive: true },
      }),
      client.service.count({ where: { providerId: actor.id, status: 'ACTIVE' } }),
      client.savedTrack.count({ where: { userId: actor.id } }),
      client.follow.count({ where: { followerId: actor.id } }),
      client.connection.count({
        where: {
          status: 'ACCEPTED',
          OR: [{ requesterId: actor.id }, { addresseeId: actor.id }],
        },
      }),
      client.message.count({ where: { senderId: actor.id } }),
      client.licence.count({ where: { holderId: actor.id } }),
    ])

  // "Complete" means findable, not merely non-empty: a photo, something written,
  // and at least one role. A profile with only a display name is not a profile.
  const profileDone = Boolean(
    profile?.avatarAssetId && profile.bio && (profile.musicRoles.length > 0 || profile.genres.length > 0),
  )

  const shared: OnboardingStep[] = [
    {
      key: 'profile',
      title: 'Finish your profile',
      body: 'A photo, a line about you, and what you do. Profiles with all three get replies; the others get scrolled past.',
      href: '/app/settings',
      cta: 'Complete profile',
      done: profileDone,
    },
  ]

  const producerSteps: OnboardingStep[] = [
    {
      key: 'upload',
      title: 'Upload your first track',
      body: 'Nothing else on this list matters until there is something to sell. Preview and waveform are generated for you.',
      href: '/app/tracks/new',
      cta: 'Upload a track',
      done: trackCount > 0,
    },
    {
      key: 'price',
      title: 'Set your licence tiers',
      body: 'Decide what each licence allows and what it costs. Terms are frozen for the buyer at the moment of purchase, so they are worth thinking about once.',
      href: '/app/tracks',
      cta: 'Price a track',
      done: priced > 0,
    },
    {
      key: 'service',
      title: 'List a service',
      body: 'Mixing, mastering, a session, a topline. Beats sell themselves; services are how people book you.',
      href: '/app/services/new',
      cta: 'List a service',
      done: serviceCount > 0,
    },
  ]

  const artistSteps: OnboardingStep[] = [
    {
      key: 'save',
      title: 'Save a beat you like',
      body: 'Your library is where you compare before you commit. Saving costs nothing and keeps it out of the endless scroll.',
      href: '/beats',
      cta: 'Browse beats',
      done: savedCount > 0,
    },
    {
      key: 'licence',
      title: 'License your first beat',
      body: 'Pick a tier, and the terms are frozen at that moment. The licence and its receipt live in your library from then on.',
      href: '/beats',
      cta: 'Browse beats',
      done: licenceCount > 0,
    },
    {
      key: 'follow',
      title: 'Follow a producer',
      body: 'Your feed is chronological and shows you what the people you follow are actually putting out.',
      href: '/explore',
      cta: 'Find producers',
      done: followCount > 0,
    },
  ]

  const social: OnboardingStep[] = [
    {
      key: 'connect',
      title: 'Connect with someone',
      body: 'A connection is mutual and opens a direct line. It is the difference between watching a scene and being in one.',
      href: '/explore',
      cta: 'Find people',
      done: connectionCount > 0,
    },
    {
      key: 'message',
      title: 'Start a conversation',
      body: 'Ask about a beat, pitch a collaboration, negotiate a rate. A custom offer sent in a message becomes a project with milestones in one step.',
      href: '/app/messages',
      cta: 'Open messages',
      done: messageCount > 0,
    },
  ]

  const steps = [...shared, ...(sellsThings ? producerSteps : artistSteps), ...social]
  const doneCount = steps.filter((step) => step.done).length

  return { steps, doneCount, total: steps.length, complete: doneCount === steps.length }
}
