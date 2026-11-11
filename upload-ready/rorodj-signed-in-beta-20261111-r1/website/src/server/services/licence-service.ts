import 'server-only'
import type {
  Licence,
  LicenceStatus,
  LicenceTemplate,
  Prisma,
  PrismaClient,
  TrackLicenceOption,
} from '@/generated/prisma'
import { hasStaffRole, type SessionUser } from '@/lib/auth'
import { randomToken } from '@/lib/crypto'
import { db, type DbClient, type Tx } from '@/lib/db'
import { badRequest, conflict, forbidden, notFound, preconditionFailed } from '@/lib/errors'
import {
  getSystemLicenceTemplate,
  isLicenceTemplateKey,
  renderLicenceBody,
  SYSTEM_LICENCE_TEMPLATES,
  type LicenceRenderInput,
  type LicenceTemplateKey,
} from '@/lib/licence-templates'
import { isCurrency } from '@/lib/money'
import { syncPublishedTrackCount } from './track-service'

/**
 * Licensing.
 *
 * A licence is the contractual artefact of a sale, so this file is written on
 * the assumption that everything it produces may be read back years later in a
 * dispute:
 *
 *   * **Terms are snapshotted, never referenced.** `termsSnapshot` carries every
 *     commercial term, both parties and the work as they stood at the moment of
 *     issue, and `bodyMarkdown` carries the rendered prose. Editing a tier
 *     afterwards changes what is on sale, never what was sold.
 *   * **Prose comes from a stored template.** Bodies are rendered by
 *     `@/lib/licence-templates` from `LicenceTemplate.bodyMarkdown`. Nothing in
 *     this file concatenates contract text.
 *   * **An exclusive can be sold exactly once.** The claim is a conditional
 *     `updateMany` on `Track.exclusiveSoldAt`, so two concurrent checkouts
 *     racing for the same exclusive resolve in the database, not in JavaScript.
 *
 * LEGAL: the template wording is not legal advice and has not been reviewed by
 * a lawyer. See the notice at the top of `@/lib/licence-templates`.
 */

function hasTransaction(client: DbClient): client is PrismaClient {
  return typeof (client as PrismaClient).$transaction === 'function'
}

async function inTransaction<T>(client: DbClient, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (hasTransaction(client)) return client.$transaction(fn)
  return fn(client as Tx)
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002'
}

// ---------------------------------------------------------------------------
// System templates
// ---------------------------------------------------------------------------

/**
 * Upsert the system templates. Idempotent, so it can run at boot, in a seed or
 * lazily before a producer first prices a track.
 *
 * Updating a template never touches an issued licence: those carry their own
 * rendered body and their own snapshot.
 */
export async function ensureSystemLicenceTemplates(
  client: DbClient = db,
): Promise<LicenceTemplate[]> {
  const rows: LicenceTemplate[] = []
  for (const template of SYSTEM_LICENCE_TEMPLATES) {
    rows.push(
      await client.licenceTemplate.upsert({
        where: { key: template.key },
        create: {
          key: template.key,
          name: template.name,
          version: template.version,
          summary: template.summary,
          bodyMarkdown: template.bodyMarkdown,
          isSystem: true,
          isActive: true,
        },
        update: {
          name: template.name,
          version: template.version,
          summary: template.summary,
          bodyMarkdown: template.bodyMarkdown,
          isSystem: true,
        },
      }),
    )
  }
  return rows
}

export async function listLicenceTemplates(client: DbClient = db): Promise<LicenceTemplate[]> {
  return client.licenceTemplate.findMany({ where: { isActive: true }, orderBy: { key: 'asc' } })
}

// ---------------------------------------------------------------------------
// Licence options (the tiers a producer sells)
// ---------------------------------------------------------------------------

export interface LicenceOptionInput {
  templateKey: LicenceTemplateKey
  name: string
  description?: string | null
  position?: number
  priceMinor: number
  currency: string
  fileFormats?: string[]
  includesStems?: boolean
  /** `null` means unlimited. `0` means not permitted. They are not the same. */
  distributionLimit?: number | null
  streamLimit?: number | null
  videoLimit?: number | null
  radioStationLimit?: number | null
  allowsCommercialUse?: boolean
  allowsMonetizedVideo?: boolean
  allowsLivePerformance?: boolean
  allowsMusicVideo?: boolean
  allowsRadio?: boolean
  allowsContentId?: boolean
  termMonths?: number | null
  territory?: string
}

export interface NormalisedLicenceOption extends Required<Omit<LicenceOptionInput, 'description'>> {
  description: string | null
  /** Derived from the template, never accepted from the caller. */
  isExclusive: boolean
}

const NAME_MAX = 60
const MAX_OPTIONS_PER_TRACK = 8
const MIN_PRICE_MINOR = 1
const MAX_PRICE_MINOR = 10_000_00

function normaliseLimit(value: number | null | undefined, field: string): number | null {
  if (value === undefined || value === null) return null
  if (!Number.isInteger(value) || value < 0) {
    throw badRequest(`${field} must be a whole number of uses, or left empty for unlimited.`)
  }
  return value
}

/**
 * Validate and normalise one tier. Pure, so the pricing rules can be tested
 * without a database and asserted identically by the editor and the write path.
 */
export function normaliseLicenceOption(input: LicenceOptionInput): NormalisedLicenceOption {
  if (!isLicenceTemplateKey(input.templateKey)) {
    throw badRequest('Choose one of the available licence templates.')
  }
  const template = getSystemLicenceTemplate(input.templateKey)

  const name = input.name.trim()
  if (name.length === 0) throw badRequest('Give the licence tier a name buyers will recognise.')
  if (name.length > NAME_MAX) throw badRequest(`Tier names must be at most ${NAME_MAX} characters.`)

  if (!Number.isInteger(input.priceMinor)) {
    throw badRequest('Prices are whole minor units — never a decimal.')
  }
  if (input.priceMinor < MIN_PRICE_MINOR) {
    throw badRequest('A licence tier must have a price above zero.')
  }
  if (input.priceMinor > MAX_PRICE_MINOR) {
    throw badRequest('That price is above the platform maximum for a licence tier.')
  }
  if (!isCurrency(input.currency)) throw badRequest('That currency is not supported.')

  if (
    input.termMonths !== undefined &&
    input.termMonths !== null &&
    (!Number.isInteger(input.termMonths) || input.termMonths < 1 || input.termMonths > 600)
  ) {
    throw badRequest('A licence term is between 1 and 600 months, or left empty for perpetual.')
  }

  const territory = (input.territory ?? 'WORLDWIDE').trim().toUpperCase()
  if (territory.length === 0 || territory.length > 40) throw badRequest('Enter a valid territory.')

  const fileFormats = [...new Set((input.fileFormats ?? template.suggested.fileFormats).map((f) => f.trim()).filter(Boolean))]
  if (fileFormats.length > 8) throw badRequest('List at most 8 delivered formats.')

  return {
    templateKey: input.templateKey,
    name,
    description: input.description?.trim() || null,
    position: input.position ?? 0,
    priceMinor: input.priceMinor,
    currency: input.currency,
    fileFormats,
    includesStems: input.includesStems ?? template.suggested.includesStems,
    distributionLimit: normaliseLimit(input.distributionLimit, 'The distribution limit'),
    streamLimit: normaliseLimit(input.streamLimit, 'The stream limit'),
    videoLimit: normaliseLimit(input.videoLimit, 'The video limit'),
    radioStationLimit: normaliseLimit(input.radioStationLimit, 'The radio station limit'),
    allowsCommercialUse: input.allowsCommercialUse ?? template.suggested.allowsCommercialUse,
    allowsMonetizedVideo: input.allowsMonetizedVideo ?? template.suggested.allowsMonetizedVideo,
    allowsLivePerformance: input.allowsLivePerformance ?? template.suggested.allowsLivePerformance,
    allowsMusicVideo: input.allowsMusicVideo ?? template.suggested.allowsMusicVideo,
    allowsRadio: input.allowsRadio ?? template.suggested.allowsRadio,
    allowsContentId: input.allowsContentId ?? template.suggested.allowsContentId,
    termMonths: input.termMonths === undefined ? template.suggested.termMonths : input.termMonths,
    territory,
    // Exclusivity is a property of the template, not a checkbox: an exclusive
    // sale withdraws the work from the marketplace, which is a different
    // transaction rather than a differently-priced one.
    isExclusive: template.isExclusive,
  }
}

/** Cross-tier rules that only make sense for the set as a whole. */
export function assertLicenceOptionSet(options: NormalisedLicenceOption[]): void {
  if (options.length === 0) return
  if (options.length > MAX_OPTIONS_PER_TRACK) {
    throw badRequest(`A track can have at most ${MAX_OPTIONS_PER_TRACK} licence tiers.`)
  }

  const names = new Set<string>()
  for (const option of options) {
    const key = option.name.toLowerCase()
    if (names.has(key)) throw badRequest(`Two tiers are both called "${option.name}".`)
    names.add(key)
  }

  if (options.filter((option) => option.isExclusive).length > 1) {
    throw badRequest('A track can only have one exclusive tier.')
  }

  const currencies = new Set(options.map((option) => option.currency))
  if (currencies.size > 1) {
    throw badRequest('All tiers on one track must be priced in the same currency.')
  }

  const exclusive = options.find((option) => option.isExclusive)
  const dearestNonExclusive = options
    .filter((option) => !option.isExclusive)
    .reduce((max, option) => Math.max(max, option.priceMinor), 0)
  if (exclusive && exclusive.priceMinor < dearestNonExclusive) {
    // Not a legal rule — a sanity check. An exclusive priced below a
    // non-exclusive tier is almost always a typo, and it is cheaper to ask than
    // to unwind a sale that withdrew the track from the catalogue.
    throw badRequest('The exclusive tier is priced below a non-exclusive tier. Check the prices.')
  }
}

/**
 * Replace a track's licence tiers.
 *
 * Tiers that disappear from the input are deactivated rather than deleted:
 * order items and issued licences point at them, and the row is part of the
 * evidence of what a buyer bought.
 */
export async function setLicenceOptions(
  actor: SessionUser,
  trackId: string,
  options: LicenceOptionInput[],
  client: DbClient = db,
): Promise<TrackLicenceOption[]> {
  const track = await client.track.findFirst({
    where: { id: trackId, producerId: actor.id, deletedAt: null },
    select: { id: true, exclusiveSoldAt: true, status: true },
  })
  if (!track) throw notFound('Track not found.')
  if (track.exclusiveSoldAt) {
    throw preconditionFailed('The exclusive rights to this track have been sold; its tiers are closed.')
  }

  const normalised = options.map(normaliseLicenceOption)
  assertLicenceOptionSet(normalised)

  const templates = await ensureSystemLicenceTemplates(client)
  const templateIdByKey = new Map(templates.map((template) => [template.key, template.id]))

  return inTransaction(client, async (tx) => {
    const keptIds: string[] = []

    for (const [index, option] of normalised.entries()) {
      const templateId = templateIdByKey.get(option.templateKey)
      if (!templateId) throw badRequest('That licence template is not available.')

      const data = {
        templateId,
        description: option.description,
        position: option.position || index,
        priceMinor: option.priceMinor,
        currency: option.currency,
        fileFormats: option.fileFormats,
        includesStems: option.includesStems,
        isExclusive: option.isExclusive,
        distributionLimit: option.distributionLimit,
        streamLimit: option.streamLimit,
        videoLimit: option.videoLimit,
        radioStationLimit: option.radioStationLimit,
        allowsCommercialUse: option.allowsCommercialUse,
        allowsMonetizedVideo: option.allowsMonetizedVideo,
        allowsLivePerformance: option.allowsLivePerformance,
        allowsMusicVideo: option.allowsMusicVideo,
        allowsRadio: option.allowsRadio,
        allowsContentId: option.allowsContentId,
        termMonths: option.termMonths,
        territory: option.territory,
        isActive: true,
      }

      const row = await tx.trackLicenceOption.upsert({
        where: { trackId_name: { trackId: track.id, name: option.name } },
        create: { trackId: track.id, name: option.name, ...data },
        update: data,
      })
      keptIds.push(row.id)
    }

    await tx.trackLicenceOption.updateMany({
      where: { trackId: track.id, id: { notIn: keptIds }, isActive: true },
      data: { isActive: false },
    })

    // A published track with no purchasable tier is a listing that cannot be
    // bought, so removing the last tier unlists it rather than leaving a dead
    // buy button in the catalogue.
    if (keptIds.length === 0 && track.status === 'PUBLISHED') {
      await tx.track.update({ where: { id: track.id }, data: { status: 'UNLISTED' } })
      await syncPublishedTrackCount(tx, actor.id)
    }

    return tx.trackLicenceOption.findMany({
      where: { trackId: track.id, isActive: true },
      orderBy: { position: 'asc' },
    })
  })
}

export async function listLicenceOptions(
  trackId: string,
  options: { includeInactive?: boolean } = {},
  client: DbClient = db,
): Promise<TrackLicenceOption[]> {
  return client.trackLicenceOption.findMany({
    where: { trackId, ...(options.includeInactive ? {} : { isActive: true }) },
    orderBy: { position: 'asc' },
  })
}

// ---------------------------------------------------------------------------
// Licence numbers
// ---------------------------------------------------------------------------

// Crockford-style alphabet: no I, O, 0 or 1, because these numbers get read
// down a phone line and typed into a support form.
const NUMBER_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const NUMBER_LENGTH = 8

/** Human-readable, unambiguous licence number. Uniqueness is the index's job. */
export function generateLicenceNumber(
  now: Date = new Date(),
  randomSource: (bytes: number) => string = randomToken,
): string {
  const raw = randomSource(24).replace(/[^a-zA-Z0-9]/g, '')
  const body = Array.from({ length: NUMBER_LENGTH }, (_, index) => {
    const code = raw.charCodeAt(index % raw.length) + index
    return NUMBER_ALPHABET[code % NUMBER_ALPHABET.length]
  }).join('')
  return `ROR-L-${now.getUTCFullYear()}-${body}`
}

// ---------------------------------------------------------------------------
// Issuing
// ---------------------------------------------------------------------------

export interface IssueLicenceInput {
  trackId: string
  optionId: string
  holderId: string
  /** Set when the licence comes from a paid order — the audit trail's spine. */
  orderItemId?: string | null
  /**
   * What was actually charged. Taken from the order item, never from a client.
   * Omitted only when a producer issues a licence directly at the tier price.
   */
  priceMinor?: number
  currency?: string
}

export interface LicenceTermsSnapshot {
  version: 1
  issuedAt: string
  licenceNumber: string
  template: { key: string; name: string; version: number; legalReviewPending: true }
  work: {
    trackId: string
    title: string
    slug: string
    bpm: number | null
    musicalKey: string | null
    sampleDeclaration: string
  }
  licensor: { userId: string; displayName: string; handle: string }
  licensee: { userId: string; displayName: string; handle: string }
  option: {
    optionId: string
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
  consideration: { priceMinor: number; currency: string; orderItemId: string | null }
  /** Context a reader needs to interpret an exclusive clause years later. */
  exclusivity: {
    isExclusive: boolean
    trackExclusiveSoldAt: string | null
    priorLicencesIssued: number
  }
}

type OptionForIssue = Prisma.TrackLicenceOptionGetPayload<{
  include: {
    template: true
    track: {
      include: { producer: { select: { id: true; displayName: true; handle: true } } }
    }
  }
}>

function buildTermsSnapshot(
  option: OptionForIssue,
  licensee: { id: string; displayName: string; handle: string },
  licenceNumber: string,
  issuedAt: Date,
  consideration: { priceMinor: number; currency: string; orderItemId: string | null },
  priorLicencesIssued: number,
): LicenceTermsSnapshot {
  return {
    version: 1,
    issuedAt: issuedAt.toISOString(),
    licenceNumber,
    template: {
      key: option.template.key,
      name: option.template.name,
      version: option.template.version,
      legalReviewPending: true,
    },
    work: {
      trackId: option.track.id,
      title: option.track.title,
      slug: option.track.slug,
      bpm: option.track.bpm,
      musicalKey: option.track.musicalKey,
      sampleDeclaration: option.track.sampleDeclaration,
    },
    licensor: {
      userId: option.track.producer.id,
      displayName: option.track.producer.displayName,
      handle: option.track.producer.handle,
    },
    licensee: { userId: licensee.id, displayName: licensee.displayName, handle: licensee.handle },
    option: {
      optionId: option.id,
      name: option.name,
      priceMinor: option.priceMinor,
      currency: option.currency,
      fileFormats: option.fileFormats,
      includesStems: option.includesStems,
      isExclusive: option.isExclusive,
      distributionLimit: option.distributionLimit,
      streamLimit: option.streamLimit,
      videoLimit: option.videoLimit,
      radioStationLimit: option.radioStationLimit,
      allowsCommercialUse: option.allowsCommercialUse,
      allowsMonetizedVideo: option.allowsMonetizedVideo,
      allowsLivePerformance: option.allowsLivePerformance,
      allowsMusicVideo: option.allowsMusicVideo,
      allowsRadio: option.allowsRadio,
      allowsContentId: option.allowsContentId,
      termMonths: option.termMonths,
      territory: option.territory,
    },
    consideration,
    exclusivity: {
      isExclusive: option.isExclusive,
      trackExclusiveSoldAt: option.track.exclusiveSoldAt?.toISOString() ?? null,
      priorLicencesIssued,
    },
  }
}

function expiryFor(issuedAt: Date, termMonths: number | null): Date | null {
  if (termMonths === null) return null
  const expires = new Date(issuedAt)
  expires.setUTCMonth(expires.getUTCMonth() + termMonths)
  return expires
}

/**
 * Issue a licence.
 *
 * Runs in one transaction: the exclusivity claim, the tier deactivation, the
 * document and the counter either all happen or none do. `'system'` is the
 * order pipeline acting after a webhook confirmed payment — a greppable
 * admission that no human is on the other end of the call.
 */
export async function issueLicence(
  actor: SessionUser | 'system',
  input: IssueLicenceInput,
  client: DbClient = db,
): Promise<Licence> {
  return inTransaction(client, async (tx) => {
    const option = await tx.trackLicenceOption.findFirst({
      where: { id: input.optionId, trackId: input.trackId },
      include: {
        template: true,
        track: { include: { producer: { select: { id: true, displayName: true, handle: true } } } },
      },
    })
    if (!option) throw notFound('Licence tier not found.')

    const isSystem = actor === 'system'
    const isProducer = !isSystem && actor.id === option.track.producerId
    const isStaff = !isSystem && hasStaffRole(actor, 'SUPPORT')
    if (!isSystem && !isProducer && !isStaff) {
      throw forbidden('Only the producer of this track can issue a licence for it.')
    }

    const holder = await tx.user.findFirst({
      where: { id: input.holderId, deletedAt: null },
      select: { id: true, displayName: true, handle: true },
    })
    if (!holder) throw notFound('The licence holder account could not be found.')
    if (holder.id === option.track.producerId) {
      throw badRequest('A producer cannot license their own track to themselves.')
    }

    // The order item is the one place a price may come from; a caller-supplied
    // price is only accepted when there is no order, and even then it is
    // checked against the live tier.
    const priceMinor = input.priceMinor ?? option.priceMinor
    const currency = input.currency ?? option.currency
    if (!Number.isInteger(priceMinor) || priceMinor < 0) {
      throw badRequest('A licence price must be a whole number of minor units.')
    }
    if (!input.orderItemId && priceMinor !== option.priceMinor) {
      throw badRequest('A directly issued licence must use the tier price.')
    }

    if (input.orderItemId) {
      const existing = await tx.licence.findUnique({
        where: { orderItemId: input.orderItemId },
        select: { id: true },
      })
      // Re-delivering a webhook must not mint a second contract for one sale.
      if (existing) {
        return tx.licence.findUniqueOrThrow({ where: { id: existing.id } })
      }
    }

    const issuedAt = new Date()

    if (option.isExclusive) {
      // The whole concurrency story for exclusives is this one statement: the
      // condition and the write are the same operation, so exactly one of two
      // simultaneous buyers can claim the track.
      const claimed = await tx.track.updateMany({
        where: { id: option.track.id, exclusiveSoldAt: null },
        data: { exclusiveSoldAt: issuedAt },
      })
      if (claimed.count === 0) {
        throw conflict('The exclusive rights to this track have already been sold.')
      }

      // Nothing further can be sold: tiers off, listing withdrawn, and the
      // track removed from every open cart so no one reaches checkout with it.
      await tx.trackLicenceOption.updateMany({
        where: { trackId: option.track.id, isActive: true },
        data: { isActive: false },
      })
      await tx.track.update({
        where: { id: option.track.id },
        data: { status: 'UNLISTED' },
      })
      await tx.cartItem.deleteMany({ where: { trackId: option.track.id } })
      await syncPublishedTrackCount(tx, option.track.producerId)
    }

    const priorLicencesIssued = await tx.licence.count({
      where: { trackId: option.track.id, status: 'ACTIVE' },
    })

    const refreshed = option.isExclusive
      ? { ...option, track: { ...option.track, exclusiveSoldAt: issuedAt } }
      : option

    let licence: Licence | null = null
    for (let attempt = 0; attempt < 5 && licence === null; attempt += 1) {
      const number = generateLicenceNumber(issuedAt)
      const snapshot = buildTermsSnapshot(
        refreshed,
        holder,
        number,
        issuedAt,
        {
          priceMinor,
          currency,
          orderItemId: input.orderItemId ?? null,
        },
        priorLicencesIssued,
      )

      const renderInput: LicenceRenderInput = {
        licenceNumber: number,
        issuedAt,
        licensor: {
          displayName: option.track.producer.displayName,
          handle: option.track.producer.handle,
        },
        licensee: { displayName: holder.displayName, handle: holder.handle },
        work: {
          title: option.track.title,
          slug: option.track.slug,
          bpm: option.track.bpm,
          musicalKey: option.track.musicalKey,
          sampleDeclaration: option.track.sampleDeclaration,
        },
        option: {
          name: option.name,
          priceMinor,
          currency,
          fileFormats: option.fileFormats,
          includesStems: option.includesStems,
          isExclusive: option.isExclusive,
          distributionLimit: option.distributionLimit,
          streamLimit: option.streamLimit,
          videoLimit: option.videoLimit,
          radioStationLimit: option.radioStationLimit,
          allowsCommercialUse: option.allowsCommercialUse,
          allowsMonetizedVideo: option.allowsMonetizedVideo,
          allowsLivePerformance: option.allowsLivePerformance,
          allowsMusicVideo: option.allowsMusicVideo,
          allowsRadio: option.allowsRadio,
          allowsContentId: option.allowsContentId,
          termMonths: option.termMonths,
          territory: option.territory,
        },
        templateName: option.template.name,
        templateVersion: option.template.version,
      }

      try {
        licence = await tx.licence.create({
          data: {
            number,
            trackId: option.track.id,
            optionId: option.id,
            templateId: option.templateId,
            holderId: holder.id,
            issuerId: option.track.producerId,
            orderItemId: input.orderItemId ?? null,
            status: 'ACTIVE',
            termsSnapshot: snapshot as unknown as Prisma.InputJsonValue,
            bodyMarkdown: renderLicenceBody(option.template.bodyMarkdown, renderInput),
            priceMinor,
            currency,
            issuedAt,
            expiresAt: expiryFor(issuedAt, option.termMonths),
          },
        })
      } catch (error) {
        // Only a number collision is retryable; anything else is a real fault.
        if (!isUniqueViolation(error)) throw error
      }
    }
    if (!licence) throw conflict('Could not allocate a licence number. Please try again.')

    await tx.track.update({
      where: { id: option.track.id },
      data: { salesCount: { increment: 1 } },
    })

    return licence
  })
}

// ---------------------------------------------------------------------------
// Revocation and reads
// ---------------------------------------------------------------------------

/**
 * Revoke a licence — a chargeback, a copyright decision, a mistake by the
 * issuer. The row is never deleted and the rights record generated for it is
 * never touched: the historical fact that it was issued stays true.
 */
export async function revokeLicence(
  actor: SessionUser,
  licenceId: string,
  reason: string,
  client: DbClient = db,
): Promise<Licence> {
  const trimmed = reason.trim()
  if (trimmed.length < 3) throw badRequest('Give a reason for revoking this licence.')

  const isStaff = hasStaffRole(actor, 'SUPPORT')
  const licence = await client.licence.findFirst({
    where: { id: licenceId, ...(isStaff ? {} : { issuerId: actor.id }) },
  })
  if (!licence) throw notFound('Licence not found.')
  if (licence.status === 'REVOKED') return licence
  if (licence.status !== 'ACTIVE') {
    throw preconditionFailed('Only an active licence can be revoked.')
  }

  return inTransaction(client, async (tx) => {
    const claimed = await tx.licence.updateMany({
      where: { id: licence.id, status: 'ACTIVE' },
      data: { status: 'REVOKED', revokedAt: new Date(), revokeReason: trimmed.slice(0, 500) },
    })
    if (claimed.count === 0) throw conflict('This licence changed while it was being revoked.')
    return tx.licence.findUniqueOrThrow({ where: { id: licence.id } })
  })
}

const licenceDetailInclude = {
  track: { select: { id: true, slug: true, title: true, artworkAssetId: true, previewAssetId: true } },
  template: { select: { key: true, name: true, version: true } },
  holder: { select: { id: true, handle: true, displayName: true } },
  issuer: { select: { id: true, handle: true, displayName: true } },
  rightsRecord: { select: { id: true, number: true, contentHash: true, generatedAt: true } },
} satisfies Prisma.LicenceInclude

export type LicenceDetail = Prisma.LicenceGetPayload<{ include: typeof licenceDetailInclude }>

/** Readable by the holder, the issuer or staff. Nobody else, including buyers of other tiers. */
export async function getLicenceForHolder(
  actor: SessionUser,
  licenceId: string,
  client: DbClient = db,
): Promise<LicenceDetail> {
  const licence = await client.licence.findFirst({
    where: {
      id: licenceId,
      ...(hasStaffRole(actor, 'SUPPORT')
        ? {}
        : { OR: [{ holderId: actor.id }, { issuerId: actor.id }] }),
    },
    include: licenceDetailInclude,
  })
  if (!licence) throw notFound('Licence not found.')
  return licence
}

export interface ListLicencesInput {
  /** `held` is what a buyer sees; `issued` is the producer's sales ledger. */
  role?: 'held' | 'issued'
  status?: LicenceStatus
  trackId?: string
  cursor?: string
  limit?: number
}

export interface LicencePage {
  items: LicenceDetail[]
  nextCursor: string | null
}

export async function listLicences(
  actor: SessionUser,
  input: ListLicencesInput = {},
  client: DbClient = db,
): Promise<LicencePage> {
  const limit = Math.min(Math.max(input.limit ?? 20, 1), 100)
  const role = input.role ?? 'held'

  const items = await client.licence.findMany({
    where: {
      ...(role === 'held' ? { holderId: actor.id } : { issuerId: actor.id }),
      ...(input.status ? { status: input.status } : {}),
      ...(input.trackId ? { trackId: input.trackId } : {}),
    },
    include: licenceDetailInclude,
    orderBy: [{ issuedAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
    ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
  })

  const hasMore = items.length > limit
  const page = hasMore ? items.slice(0, limit) : items
  return { items: page, nextCursor: hasMore ? (page[page.length - 1]?.id ?? null) : null }
}
