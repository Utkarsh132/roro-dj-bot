'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { PriceField, parsePriceToMinor } from '@/components/upload/price-field'
import { errorMessage } from '@/components/upload/upload-client'
import { Button, Checkbox, Field, Input, Select, Textarea } from '@/components/ui'
import type { Currency } from '@/lib/money'
import { createServiceAction } from '../actions'

/**
 * Create a service listing and put it on sale.
 *
 * Two package shapes are offered because they are different products: a tiered
 * listing lets a buyer compare Basic against Premium, while a single package is
 * one configurable job. The service layer refuses a mix of the two, so the form
 * makes it a choice rather than a checkbox per tier.
 */

export type PackageTierKey = 'SINGLE' | 'BASIC' | 'STANDARD' | 'PREMIUM'

interface PackageState {
  tier: PackageTierKey
  name: string
  description: string
  price: string
  deliveryDays: string
  revisions: string
  includesStems: boolean
  deliverables: string
}

const TIERED: PackageTierKey[] = ['BASIC', 'STANDARD', 'PREMIUM']

function blankPackage(tier: PackageTierKey, name: string, price: string, days: string): PackageState {
  return {
    tier,
    name,
    description: '',
    price,
    deliveryDays: days,
    revisions: '2',
    includesStems: tier === 'PREMIUM',
    deliverables: '',
  }
}

const DEFAULT_TIERED: Record<PackageTierKey, PackageState> = {
  SINGLE: blankPackage('SINGLE', 'Standard', '150', '7'),
  BASIC: blankPackage('BASIC', 'Basic', '80', '5'),
  STANDARD: blankPackage('STANDARD', 'Standard', '150', '7'),
  PREMIUM: blankPackage('PREMIUM', 'Premium', '280', '10'),
}

function splitList(raw: string): string[] {
  return [...new Set(raw.split(',').map((entry) => entry.trim()).filter(Boolean))]
}

function parseDays(raw: string): number | null {
  const text = raw.trim()
  return /^\d{1,3}$/.test(text) ? Number.parseInt(text, 10) : null
}

export function ServiceForm({
  categories,
  currency,
}: {
  categories: readonly string[]
  currency: Currency
}) {
  const router = useRouter()

  const [title, setTitle] = useState('')
  const [category, setCategory] = useState(categories[0] ?? '')
  const [description, setDescription] = useState('')
  const [genres, setGenres] = useState('')
  const [tags, setTags] = useState('')
  const [deliveryDays, setDeliveryDays] = useState('7')

  const [shape, setShape] = useState<'TIERED' | 'SINGLE'>('TIERED')
  const [packages, setPackages] = useState<Record<PackageTierKey, PackageState>>(DEFAULT_TIERED)

  const [errors, setErrors] = useState<Record<string, string>>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [draftSlug, setDraftSlug] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [doneSlug, setDoneSlug] = useState<string | null>(null)

  const activeTiers: PackageTierKey[] = shape === 'SINGLE' ? ['SINGLE'] : TIERED

  const setPackageField = (tier: PackageTierKey, patch: Partial<PackageState>) =>
    setPackages((current) => ({ ...current, [tier]: { ...current[tier], ...patch } }))

  async function submit() {
    setErrors({})
    setFormError(null)

    const problems: Record<string, string> = {}
    if (title.trim().length < 2) problems.title = 'A service needs a title buyers will recognise.'
    if (!category.trim()) problems.category = 'Choose a category.'
    if (description.trim().length < 10) {
      problems.description = 'Describe what you deliver — a buyer is committing money to this.'
    }
    const serviceDays = parseDays(deliveryDays)
    if (serviceDays === null || serviceDays < 1 || serviceDays > 365) {
      problems.deliveryDays = 'Typical delivery is a whole number of days, 1 to 365.'
    }

    // Money crosses the boundary exactly once, here.
    const built = activeTiers.map((tier) => {
      const state = packages[tier]
      const price = parsePriceToMinor(state.price, currency)
      if (price.error) problems[`pkg.${tier}.price`] = price.error
      else if (price.minor === null || price.minor < 100) {
        problems[`pkg.${tier}.price`] = 'Set a price of at least 1.00 for this package.'
      }

      const days = parseDays(state.deliveryDays)
      if (days === null || days < 1 || days > 365) {
        problems[`pkg.${tier}.deliveryDays`] = 'Delivery is a whole number of days, 1 to 365.'
      }

      const revisionsText = state.revisions.trim()
      const revisions = /^\d{1,2}$/.test(revisionsText) ? Number.parseInt(revisionsText, 10) : null
      if (revisions === null || revisions > 20) {
        problems[`pkg.${tier}.revisions`] = 'Revisions is a whole number from 0 to 20.'
      }

      if (!state.name.trim()) problems[`pkg.${tier}.name`] = 'Name this package.'

      return {
        tier,
        name: state.name.trim(),
        description: state.description.trim(),
        priceMinor: price.minor ?? 0,
        currency,
        deliveryDays: days ?? 0,
        revisions: revisions ?? 0,
        includesStems: state.includesStems,
        deliverables: splitList(state.deliverables),
      }
    })

    if (Object.keys(problems).length > 0) {
      setErrors(problems)
      setFormError('Check the highlighted fields.')
      return
    }

    setBusy(true)
    try {
      const result = await createServiceAction({
        service: {
          title: title.trim(),
          category: category.trim(),
          description: description.trim(),
          genres: splitList(genres),
          tags: splitList(tags),
          deliveryDays: serviceDays ?? 7,
          currency,
        },
        packages: built,
      })

      if (!result.ok) {
        setFormError(result.message)
        setDraftSlug(result.draftSlug ?? null)
        return
      }

      setDoneSlug(result.slug ?? null)
      router.refresh()
    } catch (error) {
      setFormError(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  if (doneSlug) {
    return (
      <Section title="Your service is live">
        <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
          <strong style={{ color: 'var(--text-primary)' }}>{title}</strong> is published with{' '}
          {activeTiers.length} {activeTiers.length === 1 ? 'package' : 'packages'}. The advertised
          &ldquo;from&rdquo; price was derived from the cheapest one by the server.
        </p>
        <div className="mt-4 flex flex-wrap gap-3">
          <Link
            href={`/services/${doneSlug}`}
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
            Back to your catalogue
          </Link>
        </div>
      </Section>
    )
  }

  return (
    <div className="flex flex-col gap-6">
      <Section title="What you are offering">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Title" required error={errors.title} className="sm:col-span-2">
            {(field) => (
              <Input
                {...field}
                value={title}
                maxLength={140}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="Mix and master for a two-track single"
              />
            )}
          </Field>

          <Field label="Category" required error={errors.category}>
            {(field) => (
              <Select
                {...field}
                value={category}
                onChange={(event) => setCategory(event.target.value)}
                options={categories.map((value) => ({ value, label: value }))}
              />
            )}
          </Field>

          <Field
            label="Typical delivery (days)"
            required
            hint="The headline figure on the listing. Each package can differ."
            error={errors.deliveryDays}
          >
            {(field) => (
              <Input
                {...field}
                inputMode="numeric"
                value={deliveryDays}
                onChange={(event) => setDeliveryDays(event.target.value)}
              />
            )}
          </Field>

          <Field label="Description" required error={errors.description} className="sm:col-span-2">
            {(field) => (
              <Textarea
                {...field}
                rows={6}
                maxLength={8000}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                placeholder="What you do, what you need from the buyer, what they get back and in what format."
              />
            )}
          </Field>

          <Field label="Genres" optional hint="Comma separated, up to 10." error={errors.genres}>
            {(field) => (
              <Input {...field} value={genres} onChange={(e) => setGenres(e.target.value)} placeholder="hip hop, r&b" />
            )}
          </Field>

          <Field label="Tags" optional hint="Comma separated, up to 20." error={errors.tags}>
            {(field) => (
              <Input {...field} value={tags} onChange={(e) => setTags(e.target.value)} placeholder="analog, vocal chain" />
            )}
          </Field>
        </div>
      </Section>

      <Section
        title="Packages"
        description="A buyer either compares tiers or configures one package — the two cannot be mixed on one listing."
      >
        <div className="mb-5 flex flex-wrap gap-2">
          {(['TIERED', 'SINGLE'] as const).map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => setShape(value)}
              aria-pressed={shape === value}
              className="rounded-full border px-3 py-1.5 text-xs font-medium transition-colors"
              style={{
                borderColor: shape === value ? 'var(--accent)' : 'var(--border-subtle)',
                backgroundColor: shape === value ? 'var(--accent-soft)' : 'transparent',
                color: shape === value ? 'var(--accent)' : 'var(--text-secondary)',
              }}
            >
              {value === 'TIERED' ? 'Basic / Standard / Premium' : 'One package'}
            </button>
          ))}
        </div>

        <div className="flex flex-col gap-4">
          {activeTiers.map((tier) => {
            const state = packages[tier]
            return (
              <div
                key={tier}
                className="rounded-[var(--radius-control)] border p-4"
                style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-base)' }}
              >
                <h3 className="mb-4 text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {tier === 'SINGLE' ? 'The package' : tier.charAt(0) + tier.slice(1).toLowerCase()}
                </h3>

                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Name" required error={errors[`pkg.${tier}.name`]}>
                    {(field) => (
                      <Input
                        {...field}
                        value={state.name}
                        maxLength={140}
                        onChange={(event) => setPackageField(tier, { name: event.target.value })}
                      />
                    )}
                  </Field>

                  <Field
                    label={`Price (${currency})`}
                    required
                    hint="Whole currency units. Sent as an integer."
                    error={errors[`pkg.${tier}.price`]}
                  >
                    {(field) => (
                      <PriceField
                        id={field.id}
                        describedBy={field['aria-describedby']}
                        invalid={Boolean(errors[`pkg.${tier}.price`])}
                        value={state.price}
                        currency={currency}
                        onChange={(next) => setPackageField(tier, { price: next })}
                      />
                    )}
                  </Field>

                  <Field label="Delivery (days)" required error={errors[`pkg.${tier}.deliveryDays`]}>
                    {(field) => (
                      <Input
                        {...field}
                        inputMode="numeric"
                        value={state.deliveryDays}
                        onChange={(event) => setPackageField(tier, { deliveryDays: event.target.value })}
                      />
                    )}
                  </Field>

                  <Field
                    label="Revisions"
                    required
                    hint="0 means the delivery is final."
                    error={errors[`pkg.${tier}.revisions`]}
                  >
                    {(field) => (
                      <Input
                        {...field}
                        inputMode="numeric"
                        value={state.revisions}
                        onChange={(event) => setPackageField(tier, { revisions: event.target.value })}
                      />
                    )}
                  </Field>

                  <Field label="What is included" optional className="sm:col-span-2">
                    {(field) => (
                      <Textarea
                        {...field}
                        rows={2}
                        value={state.description}
                        onChange={(event) => setPackageField(tier, { description: event.target.value })}
                      />
                    )}
                  </Field>

                  <Field
                    label="Deliverables"
                    optional
                    hint="Comma separated, up to 20. What lands in the buyer's folder."
                    className="sm:col-span-2"
                  >
                    {(field) => (
                      <Input
                        {...field}
                        value={state.deliverables}
                        onChange={(event) => setPackageField(tier, { deliverables: event.target.value })}
                        placeholder="24-bit WAV master, MP3 320, revision notes"
                      />
                    )}
                  </Field>

                  <div className="sm:col-span-2">
                    <Checkbox
                      checked={state.includesStems}
                      onChange={(event) => setPackageField(tier, { includesStems: event.target.checked })}
                      label="Stems included"
                      description="Individual tracks, not just the mixdown."
                    />
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      </Section>

      {formError ? (
        <p
          role="alert"
          className="rounded-[var(--radius-control)] border p-3 text-sm font-medium"
          style={{ borderColor: 'var(--color-danger-500)', color: 'var(--color-danger-500)' }}
        >
          {formError}
        </p>
      ) : null}

      {draftSlug ? (
        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
          The listing <strong style={{ color: 'var(--text-primary)' }}>{draftSlug}</strong> was created
          as a draft before that failure. Fixing the packages and submitting again will create a
          second listing, so remove the draft if you do not want both.
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" onClick={() => void submit()} isLoading={busy} loadingLabel="Publishing">
          Create and publish
        </Button>
        <Link href="/app/tracks" className="text-sm underline" style={{ color: 'var(--text-secondary)' }}>
          Cancel
        </Link>
      </div>
    </div>
  )
}

function Section({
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
        <p className="mt-1 max-w-2xl text-sm" style={{ color: 'var(--text-secondary)' }}>
          {description}
        </p>
      ) : null}
      <div className="mt-5">{children}</div>
    </section>
  )
}
