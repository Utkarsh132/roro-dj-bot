import { formatMoney, isCurrency, type Currency } from './money'

/**
 * System licence templates.
 *
 * ===========================================================================
 * THESE ARE CONFIGURABLE TEMPLATES. THEY ARE NOT LEGAL ADVICE.
 * ===========================================================================
 *
 * Roro is a marketplace, not a law firm. The wording below was written by
 * engineers to give the platform a consistent, machine-renderable contract
 * shape — placeholders for the commercial terms a producer actually sets, and
 * one place where those terms turn into prose. It has not been drafted or
 * reviewed by a qualified lawyer in any jurisdiction, it takes no position on
 * which law governs a given sale, and it does not attempt to handle the
 * consumer-protection, collecting-society, moral-rights or tax consequences
 * that differ from country to country.
 *
 * Before Roro issues these to real buyers and sellers:
 *
 *   * a qualified lawyer must review every body below, per jurisdiction Roro
 *     sells into, and the reviewed wording must replace it here;
 *   * the tier names ("Basic MP3", "Exclusive", "Unlimited") are PRODUCT
 *     LABELS chosen because buyers recognise them from other beat
 *     marketplaces. They are not legal conclusions. "Exclusive" in particular
 *     does not by itself transfer copyright, and "Unlimited" describes the
 *     numeric limits this platform stops enforcing, not an absence of
 *     restrictions;
 *   * the platform must decide, in writing, whether it is a party to the
 *     agreement or only the venue where two users contract with each other.
 *     The bodies below say the latter. That is a business decision that needs
 *     confirming, not a fact this file can establish.
 *
 * Contract prose is assembled here and nowhere else. Services render a licence
 * body by interpolating a `TrackLicenceOption`'s commercial terms into a stored
 * `LicenceTemplate.bodyMarkdown` via `renderLicenceBody`; no other module may
 * concatenate contract text, because text assembled ad hoc cannot be reviewed,
 * versioned or reproduced from a snapshot later.
 */

export const LEGAL_REVIEW_NOTICE =
  'TEMPLATE PENDING LEGAL REVIEW — this document was generated from a ' +
  'configurable Roro template that has not been reviewed by a qualified ' +
  'lawyer. Tier names are product labels, not legal conclusions. Both parties ' +
  'should take their own legal advice before relying on it.'

/** The banner embedded verbatim at the top of every stored template body. */
const NOTICE_BLOCK = [
  '> **TEMPLATE PENDING LEGAL REVIEW.**',
  '> This wording is a Roro template, not legal advice, and has not been',
  '> reviewed by a qualified lawyer. The tier name is a product label used',
  '> across beat marketplaces — it is not a legal conclusion about what',
  '> rights change hands. Both parties should take their own advice before',
  '> relying on this document.',
].join('\n')

const SIGNATURE_BLOCK = [
  '## 9. Record of agreement',
  '',
  'This licence was issued electronically through Roro on {{issueDate}} and is',
  'identified by licence number **{{licenceNumber}}**. Roro records a',
  'tamper-evident rights record of the terms above at the moment of issue; that',
  'record is evidence of what was agreed and when, and is not itself a',
  'determination of ownership.',
  '',
  'Roro provides the venue and the record. The agreement is between the',
  'Licensor and the Licensee.',
].join('\n')

// ---------------------------------------------------------------------------
// Template keys
// ---------------------------------------------------------------------------

export const LICENCE_TEMPLATE_KEYS = [
  'basic-mp3',
  'premium-wav',
  'trackout-stems',
  'unlimited',
  'exclusive',
] as const

export type LicenceTemplateKey = (typeof LICENCE_TEMPLATE_KEYS)[number]

export function isLicenceTemplateKey(value: string): value is LicenceTemplateKey {
  return (LICENCE_TEMPLATE_KEYS as readonly string[]).includes(value)
}

export interface SystemLicenceTemplate {
  key: LicenceTemplateKey
  name: string
  /** Bumped whenever the body changes, so issued licences stay attributable. */
  version: number
  summary: string
  bodyMarkdown: string
  /**
   * Defaults offered in the producer's editor. A producer may change any of
   * them; only `isExclusive` is a property of the template itself, because an
   * exclusive sale is a different transaction, not a different price.
   */
  isExclusive: boolean
  suggested: {
    fileFormats: string[]
    includesStems: boolean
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
  }
}

// ---------------------------------------------------------------------------
// Interpolation
// ---------------------------------------------------------------------------

/**
 * The commercial and identifying facts a licence body needs. Everything here
 * is snapshotted onto the issued `Licence`, so a template edit made afterwards
 * can never change what an executed agreement says.
 */
export interface LicenceRenderInput {
  licenceNumber: string
  issuedAt: Date
  licensor: { displayName: string; handle: string }
  licensee: { displayName: string; handle: string }
  work: {
    title: string
    slug: string
    bpm: number | null
    musicalKey: string | null
    sampleDeclaration: string
  }
  option: {
    name: string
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
  }
  templateName: string
  templateVersion: number
}

/**
 * A numeric limit. `null` means the tier does not cap this use at all;
 * `0` means the use is not permitted. The two are deliberately different, and
 * rendering them identically would misstate the deal.
 */
export function formatLimit(limit: number | null, unit: string): string {
  if (limit === null) return `Unlimited ${unit}`
  if (limit === 0) return `Not permitted`
  return `Up to ${limit.toLocaleString('en-US')} ${unit}`
}

export function formatPermission(allowed: boolean, what: string): string {
  return allowed ? `Permitted — ${what}` : `Not permitted — ${what}`
}

export function formatTerm(termMonths: number | null): string {
  if (termMonths === null) {
    return 'Perpetual — this licence does not expire on a fixed date, subject to clause 7'
  }
  return `${termMonths} months from the issue date, after which the rights in clause 3 end unless renewed`
}

function formatFormats(formats: string[]): string {
  return formats.length > 0 ? formats.join(', ') : 'As delivered by the Licensor'
}

function currencyOrFallback(value: string): Currency {
  return isCurrency(value) ? value : 'EUR'
}

/** The placeholder map a body is rendered against. Keys map to `{{token}}`. */
export function buildPlaceholders(input: LicenceRenderInput): Record<string, string> {
  const { option, work } = input
  return {
    licenceNumber: input.licenceNumber,
    issueDate: input.issuedAt.toISOString().slice(0, 10),
    templateName: input.templateName,
    templateVersion: String(input.templateVersion),

    licensorName: input.licensor.displayName,
    licensorHandle: `@${input.licensor.handle}`,
    licenseeName: input.licensee.displayName,
    licenseeHandle: `@${input.licensee.handle}`,

    workTitle: work.title,
    workSlug: work.slug,
    workBpm: work.bpm === null ? 'not stated' : `${work.bpm} BPM`,
    workKey: work.musicalKey ?? 'not stated',
    sampleDeclaration: work.sampleDeclaration,

    tierName: option.name,
    price: formatMoney(option.priceMinor, currencyOrFallback(option.currency)),
    currency: option.currency,
    territory: option.territory === 'WORLDWIDE' ? 'Worldwide' : option.territory,
    term: formatTerm(option.termMonths),
    fileFormats: formatFormats(option.fileFormats),
    stems: option.includesStems
      ? 'Included — the Licensee receives the individual track stems'
      : 'Not included — the Licensee receives the mixed master only',
    exclusivity: option.isExclusive
      ? 'Exclusive — the Licensor withdraws the work from sale on Roro on issue of this licence'
      : 'Non-exclusive — the Licensor may license the same work to others',

    distributionLimit: formatLimit(option.distributionLimit, 'distributed copies or downloads'),
    streamLimit: formatLimit(option.streamLimit, 'audio streams'),
    videoLimit: formatLimit(option.videoLimit, 'video uses'),
    radioStationLimit: formatLimit(option.radioStationLimit, 'radio stations'),

    commercialUse: formatPermission(option.allowsCommercialUse, 'use in revenue-generating releases'),
    monetizedVideo: formatPermission(option.allowsMonetizedVideo, 'monetised video (YouTube, TikTok and similar)'),
    livePerformance: formatPermission(option.allowsLivePerformance, 'live performance of the derived work'),
    musicVideo: formatPermission(option.allowsMusicVideo, 'synchronisation in one music video'),
    radio: formatPermission(option.allowsRadio, 'terrestrial or internet radio broadcast'),
    contentId: formatPermission(
      option.allowsContentId,
      'registration with a content-identification system such as YouTube Content ID',
    ),

    legalReviewNotice: LEGAL_REVIEW_NOTICE,
  }
}

const PLACEHOLDER_PATTERN = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g

export class LicenceTemplateError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LicenceTemplateError'
  }
}

/**
 * Interpolate a stored template body.
 *
 * An unknown placeholder throws rather than rendering literally: a contract
 * that ships `{{streamLimit}}` to a buyer is worse than a checkout that fails,
 * and the failure is the only signal that a template and the terms it needs
 * have drifted apart.
 */
export function renderTemplateBody(
  bodyMarkdown: string,
  placeholders: Record<string, string>,
): string {
  return bodyMarkdown.replace(PLACEHOLDER_PATTERN, (_match, token: string) => {
    const value = placeholders[token]
    if (value === undefined) {
      throw new LicenceTemplateError(
        `Licence template references unknown placeholder "${token}".`,
      )
    }
    return value
  })
}

/** Render an issued licence body from a stored template and the agreed terms. */
export function renderLicenceBody(bodyMarkdown: string, input: LicenceRenderInput): string {
  return renderTemplateBody(bodyMarkdown, buildPlaceholders(input))
}

/** Every placeholder a body refers to — used to validate a template up front. */
export function placeholdersUsed(bodyMarkdown: string): string[] {
  return [...new Set([...bodyMarkdown.matchAll(PLACEHOLDER_PATTERN)].map((match) => match[1]))]
}

// ---------------------------------------------------------------------------
// The bodies
// ---------------------------------------------------------------------------

interface BodySections {
  scopeIntro: string
  grant: string[]
  restrictions: string[]
  credit: string
  exclusivityClause: string
}

/**
 * The shared skeleton. Every tier answers the same questions in the same order,
 * so a buyer comparing two tiers is comparing like with like, and so a reviewer
 * can diff one tier against another rather than reading five unrelated
 * documents.
 */
function buildBody(sections: BodySections): string {
  return [
    NOTICE_BLOCK,
    '',
    '# {{templateName}} licence — "{{workTitle}}"',
    '',
    'Licence number **{{licenceNumber}}** · issued {{issueDate}} · template version {{templateVersion}}',
    '',
    '| | |',
    '| --- | --- |',
    '| Licensor (rights holder) | {{licensorName}} ({{licensorHandle}}) |',
    '| Licensee | {{licenseeName}} ({{licenseeHandle}}) |',
    '| Work | "{{workTitle}}" ({{workBpm}}, key {{workKey}}) |',
    '| Tier purchased | {{tierName}} |',
    '| Fee paid | {{price}} |',
    '| Territory | {{territory}} |',
    '| Term | {{term}} |',
    '| Exclusivity | {{exclusivity}} |',
    '',
    '## 1. What this document is',
    '',
    sections.scopeIntro,
    '',
    'The tier name above is the label the Licensor sold under. It is a product',
    'name, not a legal characterisation: what the Licensee may actually do is',
    'set out in clauses 3 and 4 and nowhere else.',
    '',
    '## 2. Files delivered',
    '',
    '- **Formats:** {{fileFormats}}',
    '- **Stems:** {{stems}}',
    '- **Sample declaration by the Licensor:** {{sampleDeclaration}}',
    '',
    '## 3. Rights granted',
    '',
    ...sections.grant.map((line) => `- ${line}`),
    '',
    'Usage limits for this tier:',
    '',
    '- **Distribution:** {{distributionLimit}}',
    '- **Streaming:** {{streamLimit}}',
    '- **Video:** {{videoLimit}}',
    '- **Radio:** {{radioStationLimit}}',
    '- **Commercial use:** {{commercialUse}}',
    '- **Monetised video:** {{monetizedVideo}}',
    '- **Live performance:** {{livePerformance}}',
    '- **Music video:** {{musicVideo}}',
    '- **Broadcast radio:** {{radio}}',
    '- **Content identification:** {{contentId}}',
    '',
    'A limit shown as "Unlimited" means this tier sets no numeric cap on that',
    'use. A limit shown as "Not permitted" means the use is outside this licence',
    'entirely. They are different, and neither implies the other.',
    '',
    '## 4. Restrictions',
    '',
    ...sections.restrictions.map((line) => `- ${line}`),
    '',
    '## 5. Credit',
    '',
    sections.credit,
    '',
    '## 6. Exclusivity',
    '',
    sections.exclusivityClause,
    '',
    '## 7. Ownership, warranties and termination',
    '',
    '- The Licensor states that they own or control the rights needed to grant',
    '  this licence, and that the sample declaration in clause 2 is accurate.',
    '  Roro does not verify either statement and does not warrant them.',
    '- Copyright in the underlying work stays with the Licensor except where',
    '  clause 6 says otherwise in writing.',
    '- If the fee is reversed, charged back or refunded, the rights in clause 3',
    '  end and the Licensee must stop using the work and remove distributed',
    '  copies where it is within their control to do so.',
    '- A material breach by either party may end this licence on written notice.',
    '  Ending it does not by itself unwind releases already distributed; what',
    '  happens to those is a matter for the parties and, if needed, a court.',
    '',
    '## 8. Roro\'s role, law and disputes',
    '',
    '- Roro is the marketplace through which this licence was issued and the',
    '  record-keeper for it. Roro is not a party to this agreement, gives no',
    '  legal advice, and does not adjudicate ownership.',
    '- No governing law or forum is stated in this template. That is a gap, not',
    '  an omission by design: it needs a lawyer, per jurisdiction Roro operates',
    '  in, before this template is used for real transactions.',
    '- Roro\'s dispute process can help with the transaction — payment, delivery,',
    '  refunds. It cannot decide who owns what.',
    '',
    SIGNATURE_BLOCK,
    '',
    '---',
    '',
    '_{{legalReviewNotice}}_',
  ].join('\n')
}

const SHARED_RESTRICTIONS = [
  'The Licensee may not resell, relicense, redistribute or give away the work as a beat, instrumental, sample pack or loop, whether or not for a fee.',
  'The Licensee may not register the work, or a derived work, with a performing-rights or neighbouring-rights organisation in a way that claims the Licensor\'s share of the underlying composition.',
  'The Licensee may not claim authorship of the underlying instrumental.',
  'The Licensee may not use the work in a context that is unlawful, or that presents the Licensor as endorsing a product, campaign or position, without the Licensor\'s separate written agreement.',
]

const CONTENT_ID_RESTRICTION =
  'Where clause 3 marks content identification as not permitted, the Licensee may not upload the work, or a derived work, to any content-identification or digital-fingerprint system — doing so would issue claims against the Licensor\'s other licensees.';

export const SYSTEM_LICENCE_TEMPLATES: readonly SystemLicenceTemplate[] = [
  {
    key: 'basic-mp3',
    name: 'Basic MP3',
    version: 1,
    summary:
      'Non-exclusive licence delivered as a mixed MP3, with capped distribution and streaming. Suited to demos, mixtapes and first releases.',
    isExclusive: false,
    suggested: {
      fileFormats: ['MP3 320kbps'],
      includesStems: false,
      distributionLimit: 2_500,
      streamLimit: 50_000,
      videoLimit: 1,
      radioStationLimit: 0,
      allowsCommercialUse: true,
      allowsMonetizedVideo: false,
      allowsLivePerformance: true,
      allowsMusicVideo: true,
      allowsRadio: false,
      allowsContentId: false,
      termMonths: 24,
    },
    bodyMarkdown: buildBody({
      scopeIntro: [
        'This is a **non-exclusive** licence: the Licensor keeps the work on sale',
        'and may license it to any number of other people on the same or other',
        'terms. The Licensee is buying permission to use the work within the',
        'limits below, not ownership of it.',
      ].join('\n'),
      grant: [
        'Record vocals or additional instrumentation over the work and distribute the resulting recording within the limits below.',
        'Distribute that recording on streaming and download platforms, up to the caps in this clause.',
        'Perform the derived work live, where clause 3 marks live performance as permitted.',
      ],
      restrictions: [...SHARED_RESTRICTIONS, CONTENT_ID_RESTRICTION],
      credit: [
        'The Licensee must credit the Licensor as producer in the recording\'s',
        'metadata and on release pages, in the form "Produced by',
        '{{licensorName}}" or the form the Licensor states in writing.',
      ].join('\n'),
      exclusivityClause: [
        'This tier is non-exclusive. The same work may be licensed to other',
        'buyers at any time, including after this licence is issued, and the',
        'Licensee has no claim over those other licences.',
      ].join('\n'),
    }),
  },
  {
    key: 'premium-wav',
    name: 'Premium WAV',
    version: 1,
    summary:
      'Non-exclusive licence delivered as an untagged WAV plus MP3, with higher caps and monetised video. Suited to commercial singles.',
    isExclusive: false,
    suggested: {
      fileFormats: ['WAV 24-bit', 'MP3 320kbps'],
      includesStems: false,
      distributionLimit: 10_000,
      streamLimit: 250_000,
      videoLimit: 3,
      radioStationLimit: 2,
      allowsCommercialUse: true,
      allowsMonetizedVideo: true,
      allowsLivePerformance: true,
      allowsMusicVideo: true,
      allowsRadio: true,
      allowsContentId: false,
      termMonths: 36,
    },
    bodyMarkdown: buildBody({
      scopeIntro: [
        'This is a **non-exclusive** licence delivered as an uncompressed master.',
        'The Licensor keeps the work on sale and may license it to others. The',
        'higher caps in clause 3 are the difference between this tier and the',
        'entry tier — the nature of the grant is the same.',
      ].join('\n'),
      grant: [
        'Record over the work and distribute the resulting recording within the limits below.',
        'Monetise the derived work on video platforms, where clause 3 marks monetised video as permitted.',
        'Submit the derived work to radio, up to the station cap in clause 3.',
        'Perform the derived work live, where clause 3 marks live performance as permitted.',
      ],
      restrictions: [...SHARED_RESTRICTIONS, CONTENT_ID_RESTRICTION],
      credit: [
        'The Licensee must credit the Licensor as producer in the recording\'s',
        'metadata and on release pages, in the form "Produced by',
        '{{licensorName}}" or the form the Licensor states in writing.',
      ].join('\n'),
      exclusivityClause: [
        'This tier is non-exclusive. Another buyer may hold the same rights over',
        'the same work at the same time. If the Licensee needs the work',
        'withdrawn from sale, that is the exclusive tier, and it is a different',
        'transaction at a different price.',
      ].join('\n'),
    }),
  },
  {
    key: 'trackout-stems',
    name: 'Trackout / Stems',
    version: 1,
    summary:
      'Non-exclusive licence delivered as individual stems, allowing the Licensee to remix and re-balance the arrangement.',
    isExclusive: false,
    suggested: {
      fileFormats: ['WAV stems', 'WAV 24-bit', 'MP3 320kbps'],
      includesStems: true,
      distributionLimit: 25_000,
      streamLimit: 500_000,
      videoLimit: null,
      radioStationLimit: 5,
      allowsCommercialUse: true,
      allowsMonetizedVideo: true,
      allowsLivePerformance: true,
      allowsMusicVideo: true,
      allowsRadio: true,
      allowsContentId: false,
      termMonths: 36,
    },
    bodyMarkdown: buildBody({
      scopeIntro: [
        'This is a **non-exclusive** licence delivered as separated stems. The',
        'Licensee may change the arrangement — mute, re-balance, re-pitch and',
        'rearrange parts — which the mixed-master tiers do not allow. The',
        'Licensor still owns the underlying work and still sells it.',
      ].join('\n'),
      grant: [
        'Receive the individual stems and use them to produce a new mix or arrangement of the work.',
        'Record over the work and distribute the resulting recording within the limits below.',
        'Monetise the derived work on video platforms, where clause 3 marks monetised video as permitted.',
        'Perform the derived work live and submit it to radio within the caps in clause 3.',
      ],
      restrictions: [
        ...SHARED_RESTRICTIONS,
        CONTENT_ID_RESTRICTION,
        'The stems may not be redistributed, published or resold as stems, samples or loops, in whole or in part, in any form.',
        'Rearranging the work does not make the Licensee its author; the rearrangement is a derived work built on the Licensor\'s composition.',
      ],
      credit: [
        'The Licensee must credit the Licensor as producer in the recording\'s',
        'metadata and on release pages, in the form "Produced by',
        '{{licensorName}}" or the form the Licensor states in writing.',
      ].join('\n'),
      exclusivityClause: [
        'This tier is non-exclusive. Receiving stems does not withdraw the work',
        'from sale and does not stop the Licensor licensing the same stems to',
        'other buyers.',
      ].join('\n'),
    }),
  },
  {
    key: 'unlimited',
    name: 'Unlimited',
    version: 1,
    summary:
      'Non-exclusive licence with no numeric caps on distribution, streaming or video. The work stays on sale; only the counting stops.',
    isExclusive: false,
    suggested: {
      fileFormats: ['WAV stems', 'WAV 24-bit', 'MP3 320kbps'],
      includesStems: true,
      distributionLimit: null,
      streamLimit: null,
      videoLimit: null,
      radioStationLimit: null,
      allowsCommercialUse: true,
      allowsMonetizedVideo: true,
      allowsLivePerformance: true,
      allowsMusicVideo: true,
      allowsRadio: true,
      allowsContentId: true,
      termMonths: null,
    },
    bodyMarkdown: buildBody({
      scopeIntro: [
        '"Unlimited" here means exactly one thing: this tier sets **no numeric',
        'caps** on the uses listed in clause 3. It is still a **non-exclusive**',
        'licence. The Licensor keeps the work on sale, may license it to other',
        'buyers, and keeps ownership of it. Every restriction in clause 4 still',
        'applies.',
      ].join('\n'),
      grant: [
        'Record over the work and distribute the resulting recording with no cap on copies, streams or video uses.',
        'Monetise the derived work on video platforms, where clause 3 marks monetised video as permitted.',
        'Perform the derived work live and submit it to radio without a station cap, where clause 3 permits those uses.',
        'Receive the stems where clause 2 marks them as included.',
      ],
      restrictions: [
        ...SHARED_RESTRICTIONS,
        'Where clause 3 permits content identification, the Licensee may register only their own derived recording — never the underlying instrumental on its own, which would issue claims against the Licensor and every other licensee.',
      ],
      credit: [
        'The Licensee must credit the Licensor as producer in the recording\'s',
        'metadata and on release pages, in the form "Produced by',
        '{{licensorName}}" or the form the Licensor states in writing.',
      ].join('\n'),
      exclusivityClause: [
        'Unlimited is **not** exclusive. Other buyers may hold licences over the',
        'same work, including exclusive ones bought later, in which case this',
        'licence continues on its own terms but the work leaves sale. If the',
        'Licensee wants the work withdrawn, that is the exclusive tier.',
      ].join('\n'),
    }),
  },
  {
    key: 'exclusive',
    name: 'Exclusive',
    version: 1,
    summary:
      'Exclusive licence: the work is withdrawn from sale on issue. Earlier non-exclusive licences already sold continue to run — this is not a buy-out of copyright.',
    isExclusive: true,
    suggested: {
      fileFormats: ['WAV stems', 'WAV 24-bit', 'MP3 320kbps'],
      includesStems: true,
      distributionLimit: null,
      streamLimit: null,
      videoLimit: null,
      radioStationLimit: null,
      allowsCommercialUse: true,
      allowsMonetizedVideo: true,
      allowsLivePerformance: true,
      allowsMusicVideo: true,
      allowsRadio: true,
      allowsContentId: true,
      termMonths: null,
    },
    bodyMarkdown: buildBody({
      scopeIntro: [
        'This is an **exclusive** licence. On issue, Roro withdraws the work from',
        'sale and deactivates the Licensor\'s remaining tiers for it, so no',
        'further licence can be sold through the platform.',
        '',
        'Three things "exclusive" does **not** mean, and they are the three',
        'things buyers most often assume:',
        '',
        '1. It is **not** a transfer of copyright. The Licensor remains the',
        '   author and owner of the underlying work unless a separate written',
        '   assignment says otherwise. This template contains no assignment.',
        '2. It does **not** cancel licences already sold. Anyone who bought a',
        '   non-exclusive tier before this licence was issued keeps it, and',
        '   their releases stay up. Roro shows how many such licences exist;',
        '   the Licensee should check that before buying.',
        '3. It does **not** stop the Licensor performing, using or referring to',
        '   their own work, unless clause 6 is amended in writing.',
      ].join('\n'),
      grant: [
        'Record over the work and distribute the resulting recording without numeric caps.',
        'Monetise the derived work, perform it live, submit it to radio and synchronise it in video, where clause 3 permits those uses.',
        'Receive the stems where clause 2 marks them as included.',
        'Be the only buyer able to obtain a licence to this work through Roro from the moment this licence is issued.',
      ],
      restrictions: [
        ...SHARED_RESTRICTIONS,
        'Where clause 3 permits content identification, the Licensee may register only their own derived recording. Registering the underlying instrumental would issue claims against licences the Licensor sold before this one, which clause 6 preserves.',
      ],
      credit: [
        'The Licensee must credit the Licensor as producer in the recording\'s',
        'metadata and on release pages, in the form "Produced by',
        '{{licensorName}}" or the form the Licensor states in writing, unless',
        'the parties agree otherwise in writing.',
      ].join('\n'),
      exclusivityClause: [
        'From the issue date the Licensor will not sell or grant a further',
        'licence to this work through Roro, and Roro deactivates the work\'s',
        'remaining tiers automatically as part of issuing this licence.',
        '',
        'Licences granted **before** this one survive it. This clause is',
        'forward-looking only. If the Licensee requires that no other licence',
        'exists at all, that has to be agreed with the Licensor separately and',
        'evidenced — it is not something this document can create on its own.',
        '',
        'Copyright is not assigned by this clause or by this document.',
      ].join('\n'),
    }),
  },
]

export const SYSTEM_LICENCE_TEMPLATES_BY_KEY: Readonly<
  Record<LicenceTemplateKey, SystemLicenceTemplate>
> = Object.freeze(
  Object.fromEntries(SYSTEM_LICENCE_TEMPLATES.map((template) => [template.key, template])) as Record<
    LicenceTemplateKey,
    SystemLicenceTemplate
  >,
)

export function getSystemLicenceTemplate(key: string): SystemLicenceTemplate {
  if (!isLicenceTemplateKey(key)) {
    throw new LicenceTemplateError(`Unknown licence template "${key}".`)
  }
  return SYSTEM_LICENCE_TEMPLATES_BY_KEY[key]
}
