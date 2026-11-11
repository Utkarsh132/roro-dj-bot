/**
 * Legal document registry.
 *
 * One place that knows which legal documents exist, where they live and — the
 * part that matters — what version is currently in force. Consent is recorded
 * against a version (see `LegalConsent` in the schema), so proving what someone
 * agreed to depends on this file and the page text staying in step.
 *
 * WHEN YOU CHANGE THE TEXT OF A DOCUMENT, BUMP ITS VERSION.
 *
 * Versions are ISO dates because the question asked in a dispute is always
 * "which wording was live on the day they signed up". Bumping a version does
 * not invalidate old consents: it means existing users have consented to an
 * older version, which is exactly the fact you want recorded rather than
 * papered over. Material changes to the AGB additionally require notifying
 * users and collecting fresh consent — the record here is what tells you who
 * still owes it.
 *
 * NOT LEGAL ADVICE. The wording of every document referenced here is a draft
 * prepared for review by a Fachanwalt für IT-/Medienrecht and has not been
 * reviewed. See docs/legal-review.md for what specifically needs checking.
 */

export type LegalDocumentSlug = 'agb' | 'datenschutz' | 'impressum' | 'widerruf'

export interface LegalDocumentMeta {
  slug: LegalDocumentSlug
  href: string
  /** German title — these documents are for a German audience and are authoritative in German. */
  title: string
  /** Short label for footers and inline links. */
  shortTitle: string
  /** ISO date. Bump on every material edit to the text. */
  version: string
}

export const LEGAL_DOCUMENTS = {
  agb: {
    slug: 'agb',
    href: '/agb',
    title: 'Allgemeine Geschäftsbedingungen',
    shortTitle: 'AGB',
    version: '2026-08-28',
  },
  datenschutz: {
    slug: 'datenschutz',
    href: '/datenschutz',
    title: 'Datenschutzerklärung',
    shortTitle: 'Datenschutz',
    version: '2026-08-28',
  },
  impressum: {
    slug: 'impressum',
    href: '/impressum',
    title: 'Impressum',
    shortTitle: 'Impressum',
    version: '2026-08-28',
  },
  widerruf: {
    slug: 'widerruf',
    href: '/widerruf',
    title: 'Widerrufsbelehrung',
    shortTitle: 'Widerruf',
    version: '2026-08-28',
  },
} as const satisfies Record<LegalDocumentSlug, LegalDocumentMeta>

/** Ordered for the footer. Impressum first is the German convention. */
export const LEGAL_FOOTER_LINKS: LegalDocumentMeta[] = [
  LEGAL_DOCUMENTS.impressum,
  LEGAL_DOCUMENTS.datenschutz,
  LEGAL_DOCUMENTS.agb,
  LEGAL_DOCUMENTS.widerruf,
]

/**
 * The versions a new account consents to at registration.
 *
 * Registration collects one tick covering both documents, which is permissible
 * because neither is optional for using the service — but they are stored as
 * two rows, because they are two documents that will version independently.
 */
export const REGISTRATION_CONSENT = {
  terms: LEGAL_DOCUMENTS.agb.version,
  privacy: LEGAL_DOCUMENTS.datenschutz.version,
} as const

/**
 * True when the operator has filled in real Impressum details.
 *
 * § 5 DDG requires a complete, immediately reachable provider identification,
 * and a placeholder is not one. This flag exists so the app can refuse to look
 * compliant while it is not: the Impressum page renders a visible warning and
 * the site should stay noindex until it returns true.
 *
 * Deliberately reads raw `process.env` rather than the validated env, so that a
 * missing value is a rendering condition rather than a boot failure.
 */
export function hasImprintDetails(): boolean {
  return Boolean(
    process.env.IMPRINT_LEGAL_NAME?.trim() &&
      process.env.IMPRINT_ADDRESS?.trim() &&
      process.env.IMPRINT_EMAIL?.trim(),
  )
}

export interface ImprintDetails {
  legalName: string | null
  address: string | null
  represented: string | null
  email: string | null
  phone: string | null
  vatId: string | null
  register: string | null
  /** § 18 Abs. 2 MStV — the person responsible for editorial content. */
  contentResponsible: string | null
}

export function imprintDetails(): ImprintDetails {
  // `.env` files carry no escape processing, so a multi-line address written
  // as "Street\nCity\nCountry" arrives as a literal backslash followed by an
  // "n". The Impressum renders the address with `whitespace-pre-line`, which
  // honours real newlines and shows the backslashes as characters — which is
  // exactly what was on the live page: "4E …\nVaranasi …\nIndien" on one line.
  //
  // A street address printed wrong is not cosmetic here. § 5 DDG requires an
  // address a letter can actually be sent to, and one run together with stray
  // backslashes is not obviously that.
  const value = (key: string) => {
    const raw = process.env[key]?.trim()
    return raw ? raw.replace(/\\r\\n|\\n/g, '\n') : null
  }
  return {
    legalName: value('IMPRINT_LEGAL_NAME'),
    address: value('IMPRINT_ADDRESS'),
    represented: value('IMPRINT_REPRESENTED_BY'),
    email: value('IMPRINT_EMAIL'),
    phone: value('IMPRINT_PHONE'),
    vatId: value('IMPRINT_VAT_ID'),
    register: value('IMPRINT_REGISTER'),
    contentResponsible: value('IMPRINT_CONTENT_RESPONSIBLE'),
  }
}
