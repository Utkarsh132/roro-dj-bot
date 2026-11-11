import type { TaxRule } from '@/generated/prisma'
import { db, type DbClient } from '@/lib/db'
import { badRequest } from '@/lib/errors'
import { taxOn } from '@/lib/money'

/**
 * Tax resolution.
 *
 * ARCHITECTURE NOTE — READ BEFORE TRUSTING ANY NUMBER THIS PRODUCES.
 *
 * This service implements a *mechanism*: look up a configured rate for the
 * buyer's country, apply it to a tax-exclusive taxable amount with integer
 * arithmetic, and record what was applied on the order. That mechanism is
 * correct and testable. It is not a tax engine, and nothing here should be read
 * as a statement that Roro's VAT treatment is right.
 *
 * Specifically NOT implemented, and each of them changes what should be charged:
 *
 *   * **Reverse charge / B2B.** A VAT-registered business buyer in another EU
 *     member state normally accounts for the VAT itself and is invoiced at 0%.
 *     `assessTax` charges the country rate regardless and flags the assessment
 *     for review — over-charging and flagging is recoverable; silently
 *     zero-rating on an unvalidated VAT ID is not.
 *   * **VAT-ID validation (VIES).** A VAT ID typed by a buyer is an unverified
 *     string until checked against VIES, and the check has to be logged with a
 *     consultation number to be worth anything in an audit.
 *   * **OSS / place-of-supply rules.** Which country's rate applies to a digital
 *     service depends on where the customer is established, evidenced by at
 *     least two non-contradictory pieces of evidence, and on whether the
 *     platform is the deemed supplier. This service uses a single declared
 *     country and no evidence at all.
 *   * **Reduced and zero rates by product type.** `TaxRule.appliesTo` exists for
 *     this, but which supply falls in which bucket is a legal classification.
 *   * **Non-EU jurisdictions.** US sales tax nexus, UK post-Brexit rules and
 *     everything else are simply "whatever rule rows someone configured".
 *
 * Before Roro invoices real money in production, the rule table and this
 * treatment need review by a qualified tax adviser, and the outcome of that
 * review belongs in the rules and in a proper place-of-supply implementation —
 * not in a comment.
 */
export const TAX_ARCHITECTURE_NOTE =
  'Tax is applied from a configured per-country rate. Reverse charge, VAT-ID ' +
  'validation and OSS place-of-supply rules are not implemented; assessments ' +
  'involving a VAT ID or an unconfigured country are flagged for manual review ' +
  'and require professional tax advice before invoicing.'

export interface TaxAssessmentInput {
  taxableMinor: number
  /** ISO-3166 alpha-2, as declared by the buyer. Not evidence of anything. */
  countryCode?: string | null
  /** Matches `TaxRule.appliesTo`; `ALL` is the fallback bucket. */
  appliesTo?: string
  /** Untrusted, unvalidated string. Present only to flag the assessment. */
  vatId?: string | null
}

export interface TaxAssessment {
  rateBps: number
  taxMinor: number
  label: string
  ruleId: string | null
  countryCode: string | null
  /** Stored on `Order.taxNote` so an invoice can say what was applied and why. */
  note: string
  /**
   * True when the automated treatment is known to be insufficient — a B2B
   * purchase, or a country with no configured rule. Finance must look at these
   * before the invoice is final.
   */
  requiresManualReview: boolean
}

export function normaliseCountryCode(value: string | null | undefined): string | null {
  if (!value) return null
  const trimmed = value.trim().toUpperCase()
  if (!/^[A-Z]{2}$/.test(trimmed)) {
    throw badRequest('Enter a valid two-letter country code.')
  }
  return trimmed
}

/**
 * Resolve the rule for a country: the specific `appliesTo` bucket first, then
 * the country's `ALL` bucket. No rule means no tax is applied and the
 * assessment is flagged — never a guessed rate.
 */
export async function resolveTaxRule(
  countryCode: string | null | undefined,
  appliesTo = 'ALL',
  client: DbClient = db,
): Promise<TaxRule | null> {
  const country = normaliseCountryCode(countryCode)
  if (!country) return null

  const candidates = await client.taxRule.findMany({
    where: {
      countryCode: country,
      isActive: true,
      appliesTo: appliesTo === 'ALL' ? 'ALL' : { in: [appliesTo, 'ALL'] },
    },
  })
  if (candidates.length === 0) return null

  return (
    candidates.find((rule) => rule.appliesTo === appliesTo) ??
    candidates.find((rule) => rule.appliesTo === 'ALL') ??
    null
  )
}

/**
 * Assess tax on a tax-exclusive amount. The arithmetic is `taxOn` from
 * `@/lib/money`, so rounding matches the order totals exactly.
 */
export async function assessTax(
  input: TaxAssessmentInput,
  client: DbClient = db,
): Promise<TaxAssessment> {
  if (!Number.isInteger(input.taxableMinor) || input.taxableMinor < 0) {
    throw badRequest('The taxable amount must be a whole number of minor units.')
  }

  const country = normaliseCountryCode(input.countryCode)
  const rule = await resolveTaxRule(country, input.appliesTo ?? 'ALL', client)
  const hasVatId = Boolean(input.vatId && input.vatId.trim() !== '')

  if (!rule) {
    return {
      rateBps: 0,
      taxMinor: 0,
      label: 'No tax applied',
      ruleId: null,
      countryCode: country,
      note: country
        ? `No tax rule is configured for ${country}; no tax was applied.`
        : 'No billing country was provided; no tax was applied.',
      requiresManualReview: true,
    }
  }

  const notes = [`${rule.label} at ${(rule.rateBps / 100).toFixed(2)}% for ${rule.countryCode}.`]
  if (hasVatId) {
    notes.push(
      'A VAT ID was supplied. It has not been validated and no reverse charge was ' +
        'applied; this assessment needs manual review.',
    )
  }

  return {
    rateBps: rule.rateBps,
    taxMinor: taxOn(input.taxableMinor, rule.rateBps),
    label: rule.label,
    ruleId: rule.id,
    countryCode: rule.countryCode,
    note: notes.join(' '),
    requiresManualReview: hasVatId,
  }
}
