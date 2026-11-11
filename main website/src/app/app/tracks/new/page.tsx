import type { Metadata } from 'next'
import { canSell, getCurrentUser } from '@/lib/auth'
import { SYSTEM_LICENCE_TEMPLATES } from '@/lib/licence-templates'
import { MUSICAL_KEYS } from '@/lib/validation'
import { AccessNotice, PageHeader, Shell } from '@/components/dashboard/shell'
import { TrackWizard, type TierSeed } from './track-wizard'

export const metadata: Metadata = {
  title: 'Upload a track',
  description: 'Upload audio, describe the track, price its licence tiers and publish it.',
}

export const dynamic = 'force-dynamic'

/**
 * Seeds for the tier editor.
 *
 * Only the defaults a producer edits cross to the browser. `bodyMarkdown` — the
 * contract prose, several kilobytes per template — stays on the server: the
 * editor never shows it and shipping it would put the licence text in a client
 * bundle where an edit to it would look like a change to the agreement.
 */
const TIER_SEEDS: TierSeed[] = SYSTEM_LICENCE_TEMPLATES.map((template) => ({
  key: template.key,
  name: template.name,
  summary: template.summary,
  isExclusive: template.isExclusive,
  suggested: {
    fileFormats: template.suggested.fileFormats,
    includesStems: template.suggested.includesStems,
    distributionLimit: template.suggested.distributionLimit,
    streamLimit: template.suggested.streamLimit,
    videoLimit: template.suggested.videoLimit,
    radioStationLimit: template.suggested.radioStationLimit,
    termMonths: template.suggested.termMonths,
  },
}))

/**
 * Opening prices, as text in whole currency units.
 *
 * They are a starting point in the input, not a stored default — the producer
 * types the number that is sent, and the browser converts it to minor units
 * exactly once on submit.
 */
const SUGGESTED_PRICES: Record<string, string> = {
  'basic-mp3': '29',
  'premium-wav': '59',
  'trackout-stems': '129',
  unlimited: '199',
  exclusive: '499',
}

export default async function NewTrackPage() {
  const actor = await getCurrentUser()

  if (!actor) {
    return (
      <Shell>
        <PageHeader title="Upload a track" />
        <AccessNotice
          title="Sign in to upload"
          description="A track belongs to the producer account that uploads it, so this page needs a signed-in owner."
          primaryHref="/signin?next=/app/tracks/new"
          primaryLabel="Sign in"
          secondaryHref="/beats"
          secondaryLabel="Browse beats"
        />
      </Shell>
    )
  }

  if (!canSell(actor)) {
    return (
      <Shell>
        <PageHeader title="Upload a track" />
        <AccessNotice
          title="This is a producer feature"
          description="Uploading a track means issuing licences for it, which needs a producer account. Your account can buy and download, but it cannot sell yet. You can switch in your account settings; nothing you have already bought is affected."
          primaryHref="/app/settings"
          primaryLabel="Open account settings"
          secondaryHref="/beats"
          secondaryLabel="Browse beats"
        />
      </Shell>
    )
  }

  return (
    <Shell>
      <PageHeader
        title="Upload a track"
        description="Audio first, then the details, then what you are selling. Nothing is public until the last step, and the draft survives if a step fails."
      />
      <TrackWizard
        templates={TIER_SEEDS}
        musicalKeys={MUSICAL_KEYS}
        currency="EUR"
        suggestedPrices={SUGGESTED_PRICES}
      />
    </Shell>
  )
}
