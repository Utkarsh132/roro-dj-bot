'use client'

import { useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { sendJson } from '@/components/cart/cart-client'
import { AssetUpload } from '@/components/upload/asset-upload'
import { PriceField, parsePriceToMinor } from '@/components/upload/price-field'
import {
  errorMessage,
  fieldError,
  fieldErrorsOf,
  sendJsonWithFields,
  type UploadedAssetSummary,
} from '@/components/upload/upload-client'
import { Button, Checkbox, Field, Input, Select, Textarea } from '@/components/ui'
import type { Currency } from '@/lib/money'
import { attachTrackAudioAction, setTrackLicenceOptionsAction } from '../actions'

/**
 * Upload a track, price it, publish it.
 *
 * The wizard is a client leaf because it holds a file, an upload progress and
 * four steps of unsaved state. Everything it writes goes through a server that
 * re-derives ownership: it never sends a `producerId`, a `status` or a slug, and
 * every price leaves the browser as an integer in minor units.
 */

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface TierSeed {
  key: string
  name: string
  summary: string
  isExclusive: boolean
  suggested: {
    fileFormats: string[]
    includesStems: boolean
    distributionLimit: number | null
    streamLimit: number | null
    videoLimit: number | null
    radioStationLimit: number | null
    termMonths: number | null
  }
}

export interface TrackWizardProps {
  templates: TierSeed[]
  musicalKeys: readonly string[]
  currency: Currency
  /** Suggested opening price per tier, in whole units, as text. */
  suggestedPrices: Record<string, string>
}

// ---------------------------------------------------------------------------
// Local state shapes
// ---------------------------------------------------------------------------

const SAMPLE_DECLARATIONS = [
  {
    value: 'NO_SAMPLES',
    label: 'No samples — everything in this track is mine or originally played',
  },
  {
    value: 'ROYALTY_FREE_SAMPLES',
    label: 'Royalty-free samples only (packs licensed for commercial release)',
  },
  { value: 'CLEARED_SAMPLES', label: 'Contains samples I have cleared with the rights holder' },
  { value: 'UNCLEARED_SAMPLES', label: 'Contains samples that are not cleared' },
  { value: 'NOT_DECLARED', label: 'I would rather not say yet' },
] as const

interface TierState {
  enabled: boolean
  name: string
  price: string
  description: string
  distributionLimit: string
  streamLimit: string
  videoLimit: string
  radioStationLimit: string
}

type Step = 1 | 2 | 3 | 4 | 5

const STEP_LABELS: Record<Step, string> = {
  1: 'Audio',
  2: 'Details',
  3: 'Artwork',
  4: 'Licence tiers',
  5: 'Publish',
}

interface CreatedTrack {
  id: string
  slug: string
}

/** Blank means unlimited; `0` means not permitted. They are not the same claim. */
function parseLimit(raw: string): { value: number | null; error: string | null } {
  const text = raw.trim()
  if (text.length === 0) return { value: null, error: null }
  if (!/^\d{1,9}$/.test(text)) {
    return { value: null, error: 'Enter a whole number, or leave blank for unlimited.' }
  }
  return { value: Number.parseInt(text, 10), error: null }
}

function splitList(raw: string): string[] {
  return [...new Set(raw.split(',').map((entry) => entry.trim()).filter(Boolean))]
}

// ---------------------------------------------------------------------------

export function TrackWizard({ templates, musicalKeys, currency, suggestedPrices }: TrackWizardProps) {
  const router = useRouter()

  const [step, setStep] = useState<Step>(1)
  const [master, setMaster] = useState<UploadedAssetSummary | null>(null)
  const [artwork, setArtwork] = useState<UploadedAssetSummary | null>(null)

  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [bpm, setBpm] = useState('')
  const [musicalKey, setMusicalKey] = useState('')
  const [genre, setGenre] = useState('')
  const [subgenre, setSubgenre] = useState('')
  const [mood, setMood] = useState('')
  const [tags, setTags] = useState('')
  const [instruments, setInstruments] = useState('')
  const [vocals, setVocals] = useState<'INSTRUMENTAL' | 'VOCAL'>('INSTRUMENTAL')
  const [isExplicit, setIsExplicit] = useState(false)
  const [sampleDeclaration, setSampleDeclaration] = useState<string>('NOT_DECLARED')
  const [sampleNotes, setSampleNotes] = useState('')

  const [tiers, setTiers] = useState<Record<string, TierState>>(() =>
    Object.fromEntries(
      templates.map((template) => [
        template.key,
        {
          // The two most common opening tiers are on by default; the rest are a
          // deliberate choice, because each one is a separate offer to a buyer.
          enabled: template.key === 'basic-mp3' || template.key === 'premium-wav',
          name: template.name,
          price: suggestedPrices[template.key] ?? '',
          description: '',
          distributionLimit: template.suggested.distributionLimit?.toString() ?? '',
          streamLimit: template.suggested.streamLimit?.toString() ?? '',
          videoLimit: template.suggested.videoLimit?.toString() ?? '',
          radioStationLimit: template.suggested.radioStationLimit?.toString() ?? '',
        },
      ]),
    ),
  )

  const [serverFields, setServerFields] = useState<Record<string, string[]>>({})
  const [localErrors, setLocalErrors] = useState<Record<string, string>>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<string[]>([])
  const [created, setCreated] = useState<CreatedTrack | null>(null)
  const [published, setPublished] = useState(false)

  const enabledTiers = useMemo(
    () => templates.filter((template) => tiers[template.key]?.enabled),
    [templates, tiers],
  )

  const setTier = (key: string, patch: Partial<TierState>) =>
    setTiers((current) => ({ ...current, [key]: { ...current[key]!, ...patch } }))

  const errorFor = (name: string): string | undefined =>
    localErrors[name] ?? fieldError(serverFields, name)

  const note = (line: string) => setProgress((lines) => [...lines, line])

  // -------------------------------------------------------------------------
  // Submit
  // -------------------------------------------------------------------------

  /** Convert every typed price exactly once. Rejects before anything is sent. */
  function buildLicenceOptions() {
    const problems: Record<string, string> = {}
    const options = enabledTiers.map((template, index) => {
      const state = tiers[template.key]!
      const price = parsePriceToMinor(state.price, currency)
      if (price.error) problems[`tier.${template.key}.price`] = price.error
      else if (price.minor === null || price.minor < 1) {
        problems[`tier.${template.key}.price`] = 'Give this tier a price above zero.'
      }

      const limits = {
        distributionLimit: parseLimit(state.distributionLimit),
        streamLimit: parseLimit(state.streamLimit),
        videoLimit: parseLimit(state.videoLimit),
        radioStationLimit: parseLimit(state.radioStationLimit),
      }
      for (const [field, parsed] of Object.entries(limits)) {
        if (parsed.error) problems[`tier.${template.key}.${field}`] = parsed.error
      }

      return {
        templateKey: template.key as never,
        name: state.name.trim(),
        description: state.description.trim() || null,
        position: index,
        priceMinor: price.minor ?? 0,
        currency,
        distributionLimit: limits.distributionLimit.value,
        streamLimit: limits.streamLimit.value,
        videoLimit: limits.videoLimit.value,
        radioStationLimit: limits.radioStationLimit.value,
      }
    })
    return { options, problems }
  }

  async function submit() {
    setFormError(null)
    setServerFields({})
    setLocalErrors({})

    if (!master) {
      setFormError('Upload the audio file first — step 1.')
      setStep(1)
      return
    }
    if (enabledTiers.length === 0) {
      setFormError('Enable at least one licence tier. A track with no tier cannot be bought.')
      setStep(4)
      return
    }

    const { options, problems } = buildLicenceOptions()
    if (Object.keys(problems).length > 0) {
      setLocalErrors(problems)
      setFormError('Check the highlighted tier prices and limits.')
      setStep(4)
      return
    }

    setBusy(true)
    setProgress([])

    try {
      // 1. Create the draft. No status, no producer id — the server sets both.
      let track = created
      if (!track) {
        note('Creating the draft…')
        const parsedBpm = bpm.trim() ? Number.parseInt(bpm.trim(), 10) : null
        track = await sendJsonWithFields<CreatedTrack>('/api/tracks', 'POST', {
          title: title.trim(),
          description: description.trim() || null,
          bpm: parsedBpm,
          musicalKey: musicalKey || null,
          genre: genre.trim() || null,
          subgenre: subgenre.trim() || null,
          mood: mood.trim() || null,
          tags: splitList(tags),
          instruments: splitList(instruments),
          isInstrumental: vocals === 'INSTRUMENTAL',
          hasVocals: vocals === 'VOCAL',
          isExplicit,
          sampleDeclaration,
          sampleNotes: sampleNotes.trim() || null,
          artworkAssetId: artwork?.id ?? null,
        })
        setCreated(track)
        note(`Draft created (${track.slug}).`)
      }

      // 2. Generate the preview from the uploaded master.
      note('Processing the audio and generating the preview…')
      const attached = await attachTrackAudioAction(track.id, master.id)
      if (!attached.ok) throw new Error(attached.message)
      note('Audio queued. Your draft and uploaded file are saved while the worker prepares the preview…')
      const deadline = Date.now() + 120_000
      let previewReady = false
      while (Date.now() < deadline) {
        const response = await fetch(`/api/tracks/${encodeURIComponent(track.slug)}/audio-status`, { cache: 'no-store' })
        if (!response.ok) throw new Error('Your draft is saved, but processing status is temporarily unavailable. Open your track draft to continue.')
        const body = await response.json() as { data?: { ready: boolean; audioVersion: number; status: string; message?: string } }
        if (!body.data || body.data.audioVersion !== attached.detail?.audioVersion) throw new Error('A newer audio upload is being processed. Open your draft to continue.')
        if (body.data.ready) { previewReady = true; break }
        if (body.data.status === 'DEAD') throw new Error(body.data.message ?? 'Audio processing failed. Your draft is saved.')
        await new Promise((resolve) => setTimeout(resolve, 1_500))
      }
      if (!previewReady) throw new Error('Your audio is still processing in the background. Your draft and file are saved; open the draft to continue when ready.')
      note('Preview ready.')

      // 3. Price the tiers.
      note('Saving licence tiers…')
      const priced = await setTrackLicenceOptionsAction(track.id, options)
      if (!priced.ok) throw new Error(priced.message)
      note(priced.message)

      // 4. Publish. The service asserts the preconditions and names the one
      //    that failed, so its message is shown rather than a generic failure.
      note('Publishing…')
      await sendJson(`/api/tracks/${track.slug}/publish`, 'POST')
      note('Published.')
      setPublished(true)
      router.refresh()
    } catch (error) {
      const fields = fieldErrorsOf(error)
      setServerFields(fields)
      setFormError(errorMessage(error))
      // Metadata problems belong to step 2; send the producer to the inputs.
      if (Object.keys(fields).some((key) => key !== '_form')) setStep(2)
    } finally {
      setBusy(false)
    }
  }

  // -------------------------------------------------------------------------
  // Done
  // -------------------------------------------------------------------------

  if (published && created) {
    return (
      <Panel title="Published">
        <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
          <strong style={{ color: 'var(--text-primary)' }}>{title}</strong> is live in the
          marketplace with {enabledTiers.length} licence {enabledTiers.length === 1 ? 'tier' : 'tiers'}.
        </p>
        <div className="mt-4 flex flex-wrap gap-3">
          <Link
            href={`/beats/${created.slug}`}
            className="inline-flex h-10 items-center rounded-[var(--radius-control)] px-4 text-sm font-semibold"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
          >
            View the listing
          </Link>
          <Link
            href="/app/tracks"
            className="inline-flex h-10 items-center rounded-[var(--radius-control)] border px-4 text-sm font-medium"
            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
          >
            Back to your tracks
          </Link>
        </div>
      </Panel>
    )
  }

  // -------------------------------------------------------------------------
  // Steps
  // -------------------------------------------------------------------------

  return (
    <div className="flex flex-col gap-6">
      <StepNav step={step} onSelect={setStep} canLeaveOne={Boolean(master)} />

      {step === 1 ? (
        <Panel
          title="1. Audio"
          description="The full master. RORO keeps it private and generates a short public preview from it — the master is only ever released through a paid download."
        >
          <AssetUpload
            label="Master audio file"
            hint="WAV, AIFF, FLAC or MP3. The server checks the file by decoding it, not by its extension, so a renamed file is refused with the reason."
            purpose="AUDIO_MASTER"
            visibility="PRIVATE"
            accept="audio/*"
            asset={master}
            onUploaded={setMaster}
            disabled={busy}
          />
          <StepFooter
            onNext={() => setStep(2)}
            nextDisabled={!master}
            nextHint={master ? undefined : 'Upload the audio to continue.'}
          />
        </Panel>
      ) : null}

      {step === 2 ? (
        <Panel title="2. Details" description="What buyers search on. Everything but the title is optional.">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Title" required error={errorFor('title')} className="sm:col-span-2">
              {(field) => (
                <Input
                  {...field}
                  value={title}
                  maxLength={120}
                  onChange={(event) => setTitle(event.target.value)}
                  placeholder="Midnight Drive"
                />
              )}
            </Field>

            <Field label="Description" optional error={errorFor('description')} className="sm:col-span-2">
              {(field) => (
                <Textarea
                  {...field}
                  value={description}
                  rows={4}
                  maxLength={4000}
                  onChange={(event) => setDescription(event.target.value)}
                  placeholder="Reference tracks, arrangement notes, what it suits."
                />
              )}
            </Field>

            <Field label="BPM" optional error={errorFor('bpm')} hint="Between 40 and 300.">
              {(field) => (
                <Input
                  {...field}
                  inputMode="numeric"
                  value={bpm}
                  onChange={(event) => setBpm(event.target.value)}
                  placeholder="140"
                />
              )}
            </Field>

            <Field label="Musical key" optional error={errorFor('musicalKey')}>
              {(field) => (
                <Select
                  {...field}
                  value={musicalKey}
                  onChange={(event) => setMusicalKey(event.target.value)}
                  options={[
                    { value: '', label: 'Not specified' },
                    ...musicalKeys.map((key) => ({ value: key, label: key })),
                  ]}
                />
              )}
            </Field>

            <Field label="Genre" optional error={errorFor('genre')}>
              {(field) => (
                <Input {...field} value={genre} maxLength={60} onChange={(e) => setGenre(e.target.value)} placeholder="Trap" />
              )}
            </Field>

            <Field label="Subgenre" optional error={errorFor('subgenre')}>
              {(field) => (
                <Input
                  {...field}
                  value={subgenre}
                  maxLength={60}
                  onChange={(e) => setSubgenre(e.target.value)}
                  placeholder="Drill"
                />
              )}
            </Field>

            <Field label="Mood" optional error={errorFor('mood')}>
              {(field) => (
                <Input {...field} value={mood} maxLength={60} onChange={(e) => setMood(e.target.value)} placeholder="Dark" />
              )}
            </Field>

            <Field label="Tags" optional hint="Comma separated, up to 15." error={errorFor('tags')}>
              {(field) => (
                <Input {...field} value={tags} onChange={(e) => setTags(e.target.value)} placeholder="night, 808, moody" />
              )}
            </Field>

            <Field
              label="Instruments"
              optional
              hint="Comma separated, up to 20."
              error={errorFor('instruments')}
              className="sm:col-span-2"
            >
              {(field) => (
                <Input
                  {...field}
                  value={instruments}
                  onChange={(e) => setInstruments(e.target.value)}
                  placeholder="808, piano, strings"
                />
              )}
            </Field>

            <Field label="Vocals" error={errorFor('isInstrumental')}>
              {(field) => (
                <Select
                  {...field}
                  value={vocals}
                  onChange={(event) => setVocals(event.target.value as 'INSTRUMENTAL' | 'VOCAL')}
                  options={[
                    { value: 'INSTRUMENTAL', label: 'Instrumental' },
                    { value: 'VOCAL', label: 'Has vocals' },
                  ]}
                />
              )}
            </Field>

            <div className="flex items-end pb-2">
              <Checkbox
                checked={isExplicit}
                onChange={(event) => setIsExplicit(event.target.checked)}
                label="Explicit content"
                description="Marks the listing so buyers and platforms can filter it."
              />
            </div>
          </div>

          <div
            className="mt-6 rounded-[var(--radius-control)] border p-4"
            style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-inset)' }}
          >
            <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              Your sample declaration
            </h3>
            <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>
              This is your own statement about the track, shown to buyers as your statement. RORO
              does not analyse the audio and is not confirming it — nothing here is a platform
              finding, and an inaccurate declaration stays your responsibility under the licences you
              issue.
            </p>

            <div className="mt-4 grid gap-4">
              <Field label="What is in this track?" error={errorFor('sampleDeclaration')}>
                {(field) => (
                  <Select
                    {...field}
                    value={sampleDeclaration}
                    onChange={(event) => setSampleDeclaration(event.target.value)}
                    options={SAMPLE_DECLARATIONS.map((entry) => ({ value: entry.value, label: entry.label }))}
                  />
                )}
              </Field>

              <Field
                label="Notes for buyers"
                optional
                hint="Where a sample came from, what has been cleared, anything a buyer would need before releasing."
                error={errorFor('sampleNotes')}
              >
                {(field) => (
                  <Textarea
                    {...field}
                    rows={3}
                    maxLength={2000}
                    value={sampleNotes}
                    onChange={(event) => setSampleNotes(event.target.value)}
                  />
                )}
              </Field>
            </div>
          </div>

          <StepFooter onBack={() => setStep(1)} onNext={() => setStep(3)} nextDisabled={title.trim().length < 2} />
        </Panel>
      ) : null}

      {step === 3 ? (
        <Panel
          title="3. Artwork"
          description="Optional, but a listing with artwork is the one buyers stop on. Square images look best."
        >
          <AssetUpload
            label="Cover artwork"
            hint="JPEG, PNG or WebP. Checked by decoding the image, not by its filename."
            purpose="TRACK_ARTWORK"
            visibility="PUBLIC"
            accept="image/*"
            asset={artwork}
            onUploaded={setArtwork}
            disabled={busy}
          />
          <StepFooter onBack={() => setStep(2)} onNext={() => setStep(4)} nextLabel={artwork ? 'Continue' : 'Skip artwork'} />
        </Panel>
      ) : null}

      {step === 4 ? (
        <Panel
          title="4. Licence tiers"
          description="Each tier is a separate offer. Enable the ones you want to sell and set a price for each."
        >
          <div
            className="mb-5 rounded-[var(--radius-control)] border p-4 text-xs"
            style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-inset)', color: 'var(--text-secondary)' }}
          >
            <p className="font-semibold" style={{ color: 'var(--text-primary)' }}>
              Limits: blank and 0 are different promises
            </p>
            <ul className="mt-2 flex flex-col gap-1">
              <li>
                <strong style={{ color: 'var(--text-primary)' }}>Blank</strong> — unlimited. The buyer
                may do this without a cap, and you are not counting.
              </li>
              <li>
                <strong style={{ color: 'var(--text-primary)' }}>0</strong> — not permitted. The buyer
                may not do this at all under this tier.
              </li>
              <li>
                A number is the cap the licence states. Once it is issued, the terms are frozen into
                the buyer&rsquo;s copy — editing a tier later changes what is on sale, never what was
                sold.
              </li>
            </ul>
            <p className="mt-2">
              All tiers on one track are priced in {currency}.
            </p>
          </div>

          <div className="flex flex-col gap-3">
            {templates.map((template) => {
              const state = tiers[template.key]!
              return (
                <div
                  key={template.key}
                  className="rounded-[var(--radius-control)] border p-4"
                  style={{
                    borderColor: state.enabled ? 'var(--accent)' : 'var(--border-subtle)',
                    backgroundColor: state.enabled ? 'var(--surface-base)' : 'transparent',
                  }}
                >
                  <Checkbox
                    checked={state.enabled}
                    onChange={(event) => setTier(template.key, { enabled: event.target.checked })}
                    label={
                      <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                        {template.name}
                        {template.isExclusive ? ' — exclusive' : ''}
                      </span>
                    }
                    description={template.summary}
                  />

                  {state.enabled ? (
                    <div className="mt-4 grid gap-4 sm:grid-cols-2">
                      <Field label="Tier name buyers see" error={errorFor(`tier.${template.key}.name`)}>
                        {(field) => (
                          <Input
                            {...field}
                            value={state.name}
                            maxLength={60}
                            onChange={(event) => setTier(template.key, { name: event.target.value })}
                          />
                        )}
                      </Field>

                      <Field
                        label={`Price (${currency})`}
                        required
                        hint="Whole currency units — it is sent to the server as an integer."
                        error={errorFor(`tier.${template.key}.price`)}
                      >
                        {(field) => (
                          <PriceField
                            id={field.id}
                            describedBy={field['aria-describedby']}
                            invalid={Boolean(errorFor(`tier.${template.key}.price`))}
                            value={state.price}
                            currency={currency}
                            onChange={(next) => setTier(template.key, { price: next })}
                          />
                        )}
                      </Field>

                      <Field
                        label="Description"
                        optional
                        className="sm:col-span-2"
                        error={errorFor(`tier.${template.key}.description`)}
                      >
                        {(field) => (
                          <Input
                            {...field}
                            value={state.description}
                            onChange={(event) => setTier(template.key, { description: event.target.value })}
                            placeholder="What this tier includes, in your words."
                          />
                        )}
                      </Field>

                      <LimitField
                        label="Distribution limit"
                        value={state.distributionLimit}
                        error={errorFor(`tier.${template.key}.distributionLimit`)}
                        onChange={(next) => setTier(template.key, { distributionLimit: next })}
                      />
                      <LimitField
                        label="Stream limit"
                        value={state.streamLimit}
                        error={errorFor(`tier.${template.key}.streamLimit`)}
                        onChange={(next) => setTier(template.key, { streamLimit: next })}
                      />
                      <LimitField
                        label="Music video limit"
                        value={state.videoLimit}
                        error={errorFor(`tier.${template.key}.videoLimit`)}
                        onChange={(next) => setTier(template.key, { videoLimit: next })}
                      />
                      <LimitField
                        label="Radio station limit"
                        value={state.radioStationLimit}
                        error={errorFor(`tier.${template.key}.radioStationLimit`)}
                        onChange={(next) => setTier(template.key, { radioStationLimit: next })}
                      />
                    </div>
                  ) : null}
                </div>
              )
            })}
          </div>

          <StepFooter
            onBack={() => setStep(3)}
            onNext={() => setStep(5)}
            nextDisabled={enabledTiers.length === 0}
            nextHint={enabledTiers.length === 0 ? 'Enable at least one tier.' : undefined}
          />
        </Panel>
      ) : null}

      {step === 5 ? (
        <Panel
          title="5. Review and publish"
          description="Publishing needs a processed preview and at least one active tier. If the server refuses, it names the reason."
        >
          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            <Summary label="Title">{title.trim() || '—'}</Summary>
            <Summary label="Audio">{master?.originalName ?? master?.mimeType ?? 'Not uploaded'}</Summary>
            <Summary label="Artwork">{artwork ? (artwork.originalName ?? 'Uploaded') : 'None'}</Summary>
            <Summary label="Tiers">
              {enabledTiers.length === 0
                ? 'None'
                : enabledTiers.map((template) => tiers[template.key]!.name).join(', ')}
            </Summary>
            <Summary label="Your sample declaration">
              {SAMPLE_DECLARATIONS.find((entry) => entry.value === sampleDeclaration)?.label ?? '—'}
            </Summary>
            <Summary label="Currency">{currency}</Summary>
          </dl>

          {progress.length > 0 ? (
            <ol
              className="mt-5 flex flex-col gap-1 rounded-[var(--radius-control)] border p-3 text-xs"
              style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-inset)', color: 'var(--text-secondary)' }}
            >
              {progress.map((line, index) => (
                <li key={`${line}-${index}`}>{line}</li>
              ))}
            </ol>
          ) : null}

          {formError ? (
            <p
              role="alert"
              className="mt-4 rounded-[var(--radius-control)] border p-3 text-sm font-medium"
              style={{ borderColor: 'var(--color-danger-500)', color: 'var(--color-danger-500)' }}
            >
              {formError}
            </p>
          ) : null}

          {created && !published ? (
            <p className="mt-3 text-xs" style={{ color: 'var(--text-muted)' }}>
              The draft <strong style={{ color: 'var(--text-primary)' }}>{created.slug}</strong> was
              created and is safe. Retrying continues from where it stopped rather than creating a
              second track.{' '}
              <Link href={`/app/tracks/${created.slug}`} className="underline" style={{ color: 'var(--accent)' }}>
                Open the draft
              </Link>
              .
            </p>
          ) : null}

          <div className="mt-5 flex flex-wrap items-center gap-3">
            <Button type="button" variant="secondary" onClick={() => setStep(4)} disabled={busy}>
              Back
            </Button>
            <Button type="button" onClick={() => void submit()} isLoading={busy} loadingLabel="Publishing">
              {created ? 'Retry publishing' : 'Create and publish'}
            </Button>
          </div>
        </Panel>
      ) : null}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Local presentation pieces
// ---------------------------------------------------------------------------

function Panel({
  title,
  description,
  children,
}: {
  title: string
  description?: string
  children: React.ReactNode
}) {
  return (
    <section
      className="rounded-[var(--radius-card)] border p-4 sm:p-6"
      style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
    >
      <h2 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
        {title}
      </h2>
      {description ? (
        <p className="mt-1 mb-5 max-w-2xl text-sm" style={{ color: 'var(--text-secondary)' }}>
          {description}
        </p>
      ) : (
        <div className="mb-5" />
      )}
      {children}
    </section>
  )
}

function StepNav({
  step,
  onSelect,
  canLeaveOne,
}: {
  step: Step
  onSelect: (next: Step) => void
  canLeaveOne: boolean
}) {
  return (
    <nav aria-label="Upload steps" className="scroll-x flex gap-2 pb-1">
      {([1, 2, 3, 4, 5] as Step[]).map((value) => {
        const active = value === step
        const reachable = value === 1 || canLeaveOne
        return (
          <button
            key={value}
            type="button"
            disabled={!reachable}
            aria-current={active ? 'step' : undefined}
            onClick={() => onSelect(value)}
            className="shrink-0 rounded-full border px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors disabled:opacity-50"
            style={{
              borderColor: active ? 'var(--accent)' : 'var(--border-subtle)',
              backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
              color: active ? 'var(--accent)' : 'var(--text-secondary)',
            }}
          >
            {value}. {STEP_LABELS[value]}
          </button>
        )
      })}
    </nav>
  )
}

function StepFooter({
  onBack,
  onNext,
  nextLabel = 'Continue',
  nextDisabled,
  nextHint,
}: {
  onBack?: () => void
  onNext: () => void
  nextLabel?: string
  nextDisabled?: boolean
  nextHint?: string
}) {
  return (
    <div className="mt-6 flex flex-wrap items-center gap-3">
      {onBack ? (
        <Button type="button" variant="secondary" onClick={onBack}>
          Back
        </Button>
      ) : null}
      <Button type="button" onClick={onNext} disabled={nextDisabled}>
        {nextLabel}
      </Button>
      {nextHint ? (
        <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
          {nextHint}
        </span>
      ) : null}
    </div>
  )
}

function LimitField({
  label,
  value,
  error,
  onChange,
}: {
  label: string
  value: string
  error?: string
  onChange: (next: string) => void
}) {
  return (
    <Field label={label} error={error} hint={value.trim() === '' ? 'Unlimited' : value.trim() === '0' ? 'Not permitted' : undefined}>
      {(field) => (
        <Input
          {...field}
          inputMode="numeric"
          value={value}
          placeholder="Blank = unlimited"
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </Field>
  )
}

function Summary({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs" style={{ color: 'var(--text-muted)' }}>
        {label}
      </dt>
      <dd className="mt-0.5" style={{ color: 'var(--text-primary)' }}>
        {children}
      </dd>
    </div>
  )
}
