import 'server-only'
import type { Availability, Profile, Prisma, SocialLink } from '@/generated/prisma'
import type { SessionUser } from '@/lib/auth'
import { syncBadges } from '@/lib/badges'
import { db, type DbClient } from '@/lib/db'
import { badRequest, notFound, validationFailed } from '@/lib/errors'
import { indexEntity } from './search-service'
import { withTransaction } from './auth-service'

/**
 * The profile a producer or artist presents.
 *
 * Two constraints run through the whole file. Presentation is chosen from
 * closed sets — a template key and an accent colour, never markup, never CSS —
 * so a storefront cannot become an injection surface. And every id the caller
 * supplies (an asset, a featured track, a featured service) is resolved through
 * a predicate that includes the owner, so a profile can only ever point at
 * things its owner actually has.
 */

// ---------------------------------------------------------------------------
// Closed sets
// ---------------------------------------------------------------------------

/** Layout keys the renderer knows. Anything else is refused, not sanitised. */
export const STOREFRONT_TEMPLATES = ['classic', 'minimal', 'studio', 'gallery', 'zine'] as const
export type StorefrontTemplate = (typeof STOREFRONT_TEMPLATES)[number]

/** Accent names, resolved to real colours in the stylesheet. Not hex input. */
export const ACCENT_COLORS = ['violet', 'amber', 'emerald', 'sky', 'rose', 'slate'] as const
export type AccentColor = (typeof ACCENT_COLORS)[number]

export const SOCIAL_PLATFORMS = [
  'website',
  'instagram',
  'youtube',
  'soundcloud',
  'spotify',
  'bandcamp',
  'tiktok',
  'x',
  'beatstars',
  'appleMusic',
  'discord',
  'linkedin',
  'twitch',
  'patreon',
] as const
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number]

export const MAX_SOCIAL_LINKS = 8
const MAX_LIST_ITEMS = 12
const MAX_LIST_ITEM_LENGTH = 40

export function isStorefrontTemplate(value: string): value is StorefrontTemplate {
  return (STOREFRONT_TEMPLATES as readonly string[]).includes(value)
}

export function isAccentColor(value: string): value is AccentColor {
  return (ACCENT_COLORS as readonly string[]).includes(value)
}

export function isSocialPlatform(value: string): value is SocialPlatform {
  return (SOCIAL_PLATFORMS as readonly string[]).includes(value)
}

/**
 * Only `http:` and `https:` survive. `javascript:` and `data:` links on a public
 * profile are a phishing primitive, and a scheme allow-list is the only check
 * that reliably stops them — pattern-matching the string does not.
 */
export function isSafeExternalUrl(value: string): boolean {
  try {
    const url = new URL(value.trim())
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

function cleanList(values: string[], field: string): string[] {
  const cleaned = [
    ...new Set(
      values
        .map((value) => value.trim())
        .filter((value) => value.length > 0)
        .map((value) => value.slice(0, MAX_LIST_ITEM_LENGTH)),
    ),
  ]
  if (cleaned.length > MAX_LIST_ITEMS) {
    throw validationFailed({ [field]: [`Use at most ${MAX_LIST_ITEMS} entries.`] })
  }
  return cleaned
}

function optionalText(value: string | null | undefined, max: number, field: string): string | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null
  const trimmed = value.trim()
  if (trimmed.length === 0) return null
  if (trimmed.length > max) throw validationFailed({ [field]: [`Use at most ${max} characters.`] })
  return trimmed
}

async function requireProfile(userId: string, client: DbClient): Promise<Profile> {
  const profile = await client.profile.findUnique({ where: { userId } })
  if (!profile) throw notFound('Profile not found.')
  return profile
}

// ---------------------------------------------------------------------------
// Core details
// ---------------------------------------------------------------------------

export interface UpdateProfileInput {
  tagline?: string | null
  bio?: string | null
  city?: string | null
  country?: string | null
  timezone?: string | null
  responseTimeHours?: number | null
  genres?: string[]
  instruments?: string[]
  skills?: string[]
  languages?: string[]
  /** Instagram-style private account. Gates posts and stories, never beats. */
  isPrivate?: boolean
}

export async function updateProfile(
  actor: SessionUser,
  input: UpdateProfileInput,
  client: DbClient = db,
): Promise<Profile> {
  const data: Prisma.ProfileUpdateInput = {}

  if (input.isPrivate !== undefined) data.isPrivate = input.isPrivate

  const tagline = optionalText(input.tagline, 120, 'tagline')
  if (tagline !== undefined) data.tagline = tagline
  const bio = optionalText(input.bio, 2_000, 'bio')
  if (bio !== undefined) data.bio = bio
  const city = optionalText(input.city, 80, 'city')
  if (city !== undefined) data.city = city
  const timezone = optionalText(input.timezone, 60, 'timezone')
  if (timezone !== undefined) data.timezone = timezone

  if (input.country !== undefined) {
    if (input.country === null || input.country.trim() === '') {
      data.country = null
    } else {
      const country = input.country.trim().toUpperCase()
      if (!/^[A-Z]{2}$/.test(country)) {
        throw validationFailed({ country: ['Use a two-letter ISO country code.'] })
      }
      data.country = country
    }
  }

  if (input.responseTimeHours !== undefined) {
    if (input.responseTimeHours === null) {
      data.responseTimeHours = null
    } else {
      const hours = Math.round(input.responseTimeHours)
      if (!Number.isFinite(hours) || hours < 1 || hours > 720) {
        throw validationFailed({ responseTimeHours: ['Use between 1 and 720 hours.'] })
      }
      data.responseTimeHours = hours
    }
  }

  if (input.genres) data.genres = cleanList(input.genres, 'genres')
  if (input.instruments) data.instruments = cleanList(input.instruments, 'instruments')
  if (input.skills) data.skills = cleanList(input.skills, 'skills')
  if (input.languages) data.languages = cleanList(input.languages, 'languages')

  const profile = await client.profile.update({ where: { userId: actor.id }, data })
  await indexEntity('PERSON', actor.id, client)
  return profile
}

// ---------------------------------------------------------------------------
// Images
// ---------------------------------------------------------------------------

/**
 * Resolve an asset the actor owns, or fail as if it did not exist.
 *
 * Ownership is part of the predicate rather than a comparison afterwards, so
 * the query itself cannot return somebody else's upload.
 */
async function requireOwnedAsset(
  actor: SessionUser,
  assetId: string,
  purpose: 'AVATAR' | 'COVER_IMAGE',
  client: DbClient,
): Promise<{ id: string }> {
  const asset = await client.asset.findFirst({
    where: { id: assetId, ownerId: actor.id, purpose, status: 'READY' },
    select: { id: true },
  })
  if (!asset) throw notFound('That image is not available.')
  return asset
}

export async function setAvatar(
  actor: SessionUser,
  assetId: string | null,
  client: DbClient = db,
): Promise<Profile> {
  if (assetId !== null) await requireOwnedAsset(actor, assetId, 'AVATAR', client)
  const profile = await client.profile.update({
    where: { userId: actor.id },
    data: { avatarAssetId: assetId },
  })
  await indexEntity('PERSON', actor.id, client)
  return profile
}

export async function setBanner(
  actor: SessionUser,
  assetId: string | null,
  client: DbClient = db,
): Promise<Profile> {
  if (assetId !== null) await requireOwnedAsset(actor, assetId, 'COVER_IMAGE', client)
  return client.profile.update({ where: { userId: actor.id }, data: { bannerAssetId: assetId } })
}

// ---------------------------------------------------------------------------
// Availability
// ---------------------------------------------------------------------------

export interface SetAvailabilityInput {
  availability: Availability
  note?: string | null
  availableFrom?: Date | null
  availableUntil?: Date | null
}

/**
 * Availability is a declaration by the account holder, and the AVAILABLE_NOW
 * badge is derived from it — so badges are resynced here rather than left to
 * drift until the next scheduled run.
 */
export async function setAvailability(
  actor: SessionUser,
  input: SetAvailabilityInput,
  client: DbClient = db,
): Promise<Profile> {
  const from = input.availableFrom ?? null
  const until = input.availableUntil ?? null
  if (from && until && from.getTime() > until.getTime()) {
    throw validationFailed({ availableUntil: ['The end date must be after the start date.'] })
  }

  const profile = await client.profile.update({
    where: { userId: actor.id },
    data: {
      availability: input.availability,
      availabilityNote: optionalText(input.note, 200, 'note') ?? null,
      availableFrom: from,
      availableUntil: until,
    },
  })

  await syncBadges(actor.id, client)
  await indexEntity('PERSON', actor.id, client)
  return profile
}

// ---------------------------------------------------------------------------
// Social links
// ---------------------------------------------------------------------------

export interface SocialLinkInput {
  platform: string
  url: string
}

/** Replace the whole set: ordering is meaningful, so it is written as a list. */
export async function setSocialLinks(
  actor: SessionUser,
  links: SocialLinkInput[],
  client: DbClient = db,
): Promise<SocialLink[]> {
  if (links.length > MAX_SOCIAL_LINKS) {
    throw validationFailed({ links: [`Use at most ${MAX_SOCIAL_LINKS} links.`] })
  }

  const prepared = links.map((link, index) => {
    if (!isSocialPlatform(link.platform)) {
      throw validationFailed({ [`links.${index}.platform`]: ['Choose one of the supported platforms.'] })
    }
    const url = link.url.trim()
    if (url.length > 500 || !isSafeExternalUrl(url)) {
      throw validationFailed({ [`links.${index}.url`]: ['Enter a valid http or https link.'] })
    }
    return { platform: link.platform, url, position: index }
  })

  const profile = await requireProfile(actor.id, client)

  return withTransaction(client, async (tx) => {
    await tx.socialLink.deleteMany({ where: { profileId: profile.id } })
    if (prepared.length > 0) {
      await tx.socialLink.createMany({
        data: prepared.map((link) => ({ ...link, profileId: profile.id })),
      })
    }
    return tx.socialLink.findMany({ where: { profileId: profile.id }, orderBy: { position: 'asc' } })
  })
}

// ---------------------------------------------------------------------------
// Storefront
// ---------------------------------------------------------------------------

export interface SetStorefrontInput {
  template?: string
  accentColor?: string
}

/**
 * Storefront appearance.
 *
 * Both values are keys into sets the renderer already knows. There is
 * deliberately no path here for raw HTML, CSS or a hex colour: a marketplace
 * page that renders seller-supplied markup is a stored-XSS hole with a design
 * feature wrapped around it.
 */
export async function setStorefront(
  actor: SessionUser,
  input: SetStorefrontInput,
  client: DbClient = db,
): Promise<Profile> {
  const data: Prisma.ProfileUpdateInput = {}

  if (input.template !== undefined) {
    if (!isStorefrontTemplate(input.template)) {
      throw validationFailed({ template: ['Choose one of the available layouts.'] })
    }
    data.storefrontTemplate = input.template
  }
  if (input.accentColor !== undefined) {
    if (!isAccentColor(input.accentColor)) {
      throw validationFailed({ accentColor: ['Choose one of the available accent colours.'] })
    }
    data.accentColor = input.accentColor
  }

  if (Object.keys(data).length === 0) throw badRequest('Nothing to update.')
  return client.profile.update({ where: { userId: actor.id }, data })
}

// ---------------------------------------------------------------------------
// Featured work
// ---------------------------------------------------------------------------

export interface SetFeaturedInput {
  trackId?: string | null
  serviceId?: string | null
}

export async function setFeatured(
  actor: SessionUser,
  input: SetFeaturedInput,
  client: DbClient = db,
): Promise<Profile> {
  const data: Prisma.ProfileUpdateInput = {}

  if (input.trackId !== undefined) {
    if (input.trackId === null) {
      data.featuredTrackId = null
    } else {
      const track = await client.track.findFirst({
        where: { id: input.trackId, producerId: actor.id, deletedAt: null },
        select: { id: true },
      })
      if (!track) throw notFound('That track is not available to feature.')
      data.featuredTrackId = track.id
    }
  }

  if (input.serviceId !== undefined) {
    if (input.serviceId === null) {
      data.featuredServiceId = null
    } else {
      const service = await client.service.findFirst({
        where: { id: input.serviceId, providerId: actor.id, deletedAt: null },
        select: { id: true },
      })
      if (!service) throw notFound('That service is not available to feature.')
      data.featuredServiceId = service.id
    }
  }

  if (Object.keys(data).length === 0) throw badRequest('Nothing to update.')

  const profile = await client.profile.update({ where: { userId: actor.id }, data })
  await indexEntity('PERSON', actor.id, client)
  return profile
}
