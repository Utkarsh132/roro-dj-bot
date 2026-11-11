import { Check, Minus } from 'lucide-react'
import { Badge, Price } from '@/components/ui'
import type { Currency } from '@/lib/money'
import { LicencePurchase } from './licence-purchase'

/**
 * The licence tiers for one track, side by side.
 *
 * The plain-data prop type keeps this presentational: the page loads the rows,
 * this decides how they read. Every limit is rendered from the stored value,
 * and `null` is rendered as "Unlimited" — the schema treats null and zero as
 * different facts, so collapsing them here would misstate the contract.
 *
 * The comparison stays a server component; only the tier picker below it is a
 * client leaf, because that is the only part that has to react to a click.
 */

export interface LicenceOptionView {
  id: string
  name: string
  description: string | null
  priceMinor: number
  currency: string
  fileFormats: string[]
  includesStems: boolean
  isExclusive: boolean
  distributionLimit: number | null
  streamLimit: number | null
  videoLimit: number | null
  radioStationLimit: number | null
  allowsCommercialUse: boolean
  allowsMonetizedVideo: boolean
  allowsLivePerformance: boolean
  allowsMusicVideo: boolean
  allowsRadio: boolean
  allowsContentId: boolean
  termMonths: number | null
  territory: string
  templateName: string | null
  templateSummary: string | null
}

const NUMBER_FORMAT = new Intl.NumberFormat('en-GB')

/** `null` is "no cap"; `0` is "not permitted at all". They are not the same. */
function limitLabel(value: number | null): string {
  if (value === null) return 'Unlimited'
  if (value === 0) return 'Not permitted'
  return NUMBER_FORMAT.format(value)
}

function termLabel(months: number | null): string {
  if (months === null) return 'Unlimited'
  return months === 1 ? '1 month' : `${months} months`
}

function territoryLabel(territory: string): string {
  return territory === 'WORLDWIDE' ? 'Worldwide' : territory
}

const LIMIT_ROWS: { label: string; key: keyof LicenceOptionView }[] = [
  { label: 'Distribution copies', key: 'distributionLimit' },
  { label: 'Audio streams', key: 'streamLimit' },
  { label: 'Music videos', key: 'videoLimit' },
  { label: 'Radio stations', key: 'radioStationLimit' },
]

const PERMISSION_ROWS: { label: string; key: keyof LicenceOptionView }[] = [
  { label: 'Commercial use', key: 'allowsCommercialUse' },
  { label: 'Monetized video', key: 'allowsMonetizedVideo' },
  { label: 'Live performance', key: 'allowsLivePerformance' },
  { label: 'Music video', key: 'allowsMusicVideo' },
  { label: 'Radio broadcast', key: 'allowsRadio' },
  { label: 'Content ID', key: 'allowsContentId' },
]

function Allowed({ value }: { value: boolean }) {
  return (
    <span className="inline-flex items-center gap-1 text-xs">
      {value ? (
        <Check className="size-3.5" aria-hidden="true" style={{ color: 'var(--accent)' }} />
      ) : (
        <Minus className="size-3.5" aria-hidden="true" style={{ color: 'var(--text-muted)' }} />
      )}
      <span style={{ color: value ? 'var(--text-primary)' : 'var(--text-muted)' }}>
        {value ? 'Included' : 'Not included'}
      </span>
    </span>
  )
}

export function LicenceOptions({
  options,
  trackTitle,
  trackId,
  isSignedIn,
}: {
  options: LicenceOptionView[]
  trackTitle: string
  trackId: string
  isSignedIn: boolean
}) {
  if (options.length === 0) {
    return (
      <div
        className="rounded-[var(--radius-card)] border p-6 text-sm"
        style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
      >
        <p className="font-medium" style={{ color: 'var(--text-primary)' }}>
          No licence tiers are on sale for this beat
        </p>
        <p className="mt-1">The producer has not published pricing yet.</p>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      {/* Card stack: the primary reading on phones, and the fallback anywhere
          the comparison table would be too wide to scan. */}
      <div className="grid gap-3 sm:grid-cols-2 xl:hidden">
        {options.map((option) => (
          <article
            key={option.id}
            className="flex flex-col gap-3 rounded-[var(--radius-card)] border p-4"
            style={{ backgroundColor: 'var(--surface-raised)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {option.name}
                </h3>
                {option.templateName ? (
                  <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                    {option.templateName}
                  </p>
                ) : null}
              </div>
              {option.isExclusive ? <Badge label="Exclusive" tone="accent" /> : null}
            </div>

            <Price
              amountMinor={option.priceMinor}
              currency={option.currency as Currency}
              size="lg"
              tone="accent"
              compact
            />

            {option.description ? (
              <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                {option.description}
              </p>
            ) : null}

            <dl className="flex flex-col gap-1.5 text-xs">
              <Row label="Formats">
                {option.fileFormats.length > 0 ? option.fileFormats.join(', ') : 'Not specified'}
              </Row>
              <Row label="Stems">{option.includesStems ? 'Included' : 'Not included'}</Row>
              {LIMIT_ROWS.map((row) => (
                <Row key={row.key} label={row.label}>
                  {limitLabel(option[row.key] as number | null)}
                </Row>
              ))}
              <Row label="Term">{termLabel(option.termMonths)}</Row>
              <Row label="Territory">{territoryLabel(option.territory)}</Row>
            </dl>

            <ul className="flex flex-col gap-1">
              {PERMISSION_ROWS.map((row) => (
                <li key={row.key} className="flex items-center justify-between gap-2">
                  <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                    {row.label}
                  </span>
                  <Allowed value={option[row.key] as boolean} />
                </li>
              ))}
            </ul>
          </article>
        ))}
      </div>

      {/* Wide comparison. It scrolls inside its own container so a catalogue
          with eight tiers never makes the page itself scroll sideways. */}
      <div className="scroll-x hidden xl:block">
        <table className="w-full min-w-[720px] border-collapse text-left text-sm">
          <caption className="sr-only">Licence tiers available for {trackTitle}</caption>
          <thead>
            <tr>
              <th scope="col" className="w-48 p-3 text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                Terms
              </th>
              {options.map((option) => (
                <th
                  key={option.id}
                  scope="col"
                  className="p-3 align-top"
                  style={{ borderLeft: '1px solid var(--border-subtle)' }}
                >
                  <span className="flex flex-col gap-1">
                    <span className="flex items-center gap-2">
                      <span className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                        {option.name}
                      </span>
                      {option.isExclusive ? <Badge label="Exclusive" tone="accent" /> : null}
                    </span>
                    <Price
                      amountMinor={option.priceMinor}
                      currency={option.currency as Currency}
                      size="lg"
                      tone="accent"
                      compact
                    />
                    {option.templateSummary ? (
                      <span className="text-xs font-normal" style={{ color: 'var(--text-secondary)' }}>
                        {option.templateSummary}
                      </span>
                    ) : null}
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <TableRow label="Formats" options={options}>
              {(option) => (
                <span style={{ color: 'var(--text-primary)' }}>
                  {option.fileFormats.length > 0 ? option.fileFormats.join(', ') : 'Not specified'}
                </span>
              )}
            </TableRow>
            <TableRow label="Stems" options={options}>
              {(option) => <Allowed value={option.includesStems} />}
            </TableRow>
            {LIMIT_ROWS.map((row) => (
              <TableRow key={row.key} label={row.label} options={options}>
                {(option) => (
                  <span className="tabular-nums" style={{ color: 'var(--text-primary)' }}>
                    {limitLabel(option[row.key] as number | null)}
                  </span>
                )}
              </TableRow>
            ))}
            {PERMISSION_ROWS.map((row) => (
              <TableRow key={row.key} label={row.label} options={options}>
                {(option) => <Allowed value={option[row.key] as boolean} />}
              </TableRow>
            ))}
            <TableRow label="Term" options={options}>
              {(option) => (
                <span style={{ color: 'var(--text-primary)' }}>{termLabel(option.termMonths)}</span>
              )}
            </TableRow>
            <TableRow label="Territory" options={options}>
              {(option) => (
                <span style={{ color: 'var(--text-primary)' }}>{territoryLabel(option.territory)}</span>
              )}
            </TableRow>
          </tbody>
        </table>
      </div>

      <LicencePurchase
        trackId={trackId}
        isSignedIn={isSignedIn}
        options={options.map((option) => ({
          id: option.id,
          name: option.name,
          priceMinor: option.priceMinor,
          currency: option.currency,
          isExclusive: option.isExclusive,
        }))}
      />
    </div>
  )
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <dt style={{ color: 'var(--text-secondary)' }}>{label}</dt>
      <dd className="text-right font-medium" style={{ color: 'var(--text-primary)' }}>
        {children}
      </dd>
    </div>
  )
}

function TableRow({
  label,
  options,
  children,
}: {
  label: string
  options: LicenceOptionView[]
  children: (option: LicenceOptionView) => React.ReactNode
}) {
  return (
    <tr style={{ borderTop: '1px solid var(--border-subtle)' }}>
      <th scope="row" className="p-3 text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
        {label}
      </th>
      {options.map((option) => (
        <td key={option.id} className="p-3 text-xs" style={{ borderLeft: '1px solid var(--border-subtle)' }}>
          {children(option)}
        </td>
      ))}
    </tr>
  )
}
