/**
 * Roro demo seed.
 *
 * Deterministic and idempotent: the same SEED_RANDOM_SEED always produces the
 * same dataset, and re-running upserts rather than duplicating. No Math.random
 * and no wall clock — every timestamp is derived from BASE_DATE so a re-seed
 * does not churn the data.
 *
 * Everything here is fictional. Accounts are marked as demo data in
 * `statusReason` so a seeded environment can never be mistaken for real users.
 *
 * Run: npx prisma db seed
 */

// tsx does not load .env on its own, and this script is run outside Next.
import 'dotenv/config'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient, type Prisma } from '../src/generated/prisma'
import { hashPassword } from '../src/lib/crypto'
import { confusableKey, normalizeEmail, normalizeHandle } from '../src/lib/handles'
import { splitPlatformFee } from '../src/lib/money'
import { reindexAll } from '../src/server/services/search-service'
import {
  SYSTEM_LICENCE_TEMPLATES,
  renderLicenceBody,
} from '../src/lib/licence-templates'
import {
  DEMO_ARTISTS,
  DEMO_PRODUCERS,
  DEMO_SERVICES,
  DEMO_TRACKS,
  type DemoPerson,
} from '../scripts/demo-media/catalogue'
import { rngFor } from '../scripts/demo-media/palette'
import { clearCommercialData } from './seed/clear'
import {
  reconcileConversations,
  seedConversations,
  seedCustomOffers,
} from './seed/collaboration'
import { buildProjectPlans } from './seed/plans'
import {
  seedCopyrightReport,
  seedDailyStats,
  seedDispute,
  seedNotifications,
  seedOrders,
  seedProjects,
  seedReviews,
  seedRightsRecords,
  verifyRightsChain,
} from './seed/commerce'

// A fixed "now". Relative ages below are offsets from this instant.
const BASE_DATE = new Date('2026-08-12T12:00:00.000Z')
const DEMO_MARKER = 'Demo data — fictional account created by the Roro seed.'
const PLATFORM_FEE_BPS = Number.parseInt(process.env.PLATFORM_FEE_BPS ?? '750', 10)

const adapter = new PrismaPg({
  connectionString: process.env.DATABASE_URL ?? '',
})
const db = new PrismaClient({ adapter })

function daysAgo(days: number): Date {
  return new Date(BASE_DATE.getTime() - days * 86_400_000)
}

function hoursAgo(hours: number): Date {
  return new Date(BASE_DATE.getTime() - hours * 3_600_000)
}

interface ImageAsset {
  filename: string
  path: string
  purpose: string
  variant: string
  seed?: string
  width?: number
  height?: number
  byteSize: number
  sha256: string
  sourceType: string
  licenceNote: string
  sourceUrl?: string
  sourceAuthor?: string
}

interface AudioAsset {
  slug: string
  filename: string
  path: string
  durationSeconds: number
  byteSize: number
  sha256: string
  waveformPeaks: number[]
  licenceNote: string
}

async function loadManifests(): Promise<{ images: ImageAsset[]; audio: AudioAsset[] }> {
  const root = process.cwd()
  const imagesRaw = await readFile(path.join(root, 'data/demo-media-attribution.json'), 'utf8')
  const audioRaw = await readFile(path.join(root, 'data/demo-audio.json'), 'utf8').catch(() => '[]')
  const images = (JSON.parse(imagesRaw) as { assets: ImageAsset[] }).assets
  const audio = JSON.parse(audioRaw) as AudioAsset[]
  return { images, audio }
}

// ---------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------

interface SeededUser {
  id: string
  handle: string
  displayName: string
}

async function seedUsers(
  people: DemoPerson[],
  passwordHash: string,
): Promise<Map<string, SeededUser>> {
  const byHandle = new Map<string, SeededUser>()

  for (const [index, person] of people.entries()) {
    const email = `${person.handle}@demo.roro.example`
    const rng = rngFor(`user:${person.handle}`)

    const user = await db.user.upsert({
      where: { handle: normalizeHandle(person.handle) },
      update: { displayName: person.displayName },
      create: {
        email,
        emailNormalized: normalizeEmail(email),
        emailVerifiedAt: daysAgo(200 - index),
        passwordHash,
        handle: normalizeHandle(person.handle),
        handleDisplay: person.handle,
        handleConfusable: confusableKey(person.handle),
        displayName: person.displayName,
        role: person.role,
        status: 'ACTIVE',
        // Marks every seeded account as demo data rather than a real person.
        statusReason: DEMO_MARKER,
        createdAt: daysAgo(365 - index * 7),
        lastLoginAt: hoursAgo(rng.int(1, 200)),
        lastSeenAt: hoursAgo(rng.int(1, 72)),
      },
    })

    await db.profile.upsert({
      where: { userId: user.id },
      update: {},
      create: {
        userId: user.id,
        tagline: person.tagline,
        bio:
          `${person.displayName} is a fictional ${person.role === 'ARTIST' ? 'artist' : 'producer'} ` +
          `created for the Roro demo environment, based in ${person.city}. ` +
          `Working across ${person.genres.join(', ')}.`,
        city: person.city,
        country: person.country,
        genres: person.genres,
        instruments: person.instruments,
        skills: person.skills,
        availability: rng.pick(['AVAILABLE', 'AVAILABLE', 'LIMITED', 'UNAVAILABLE'] as const),
        providerType: person.role === 'ARTIST' ? 'NONE' : rng.bool(0.6) ? 'PROFESSIONAL' : 'PRIVATE',
        responseTimeHours: rng.int(2, 48),
        accentColor: rng.pick(['violet', 'amber', 'emerald', 'sky', 'rose'] as const),
      },
    })

    // Notification preferences: one row per group, all defaulted on.
    for (const group of [
      'SOCIAL', 'MESSAGES', 'PROJECTS', 'PAYMENTS', 'RIGHTS', 'PLATFORM', 'SUPPORT',
    ] as const) {
      await db.notificationPreference.upsert({
        where: { userId_group: { userId: user.id, group } },
        update: {},
        create: { userId: user.id, group },
      })
    }

    byHandle.set(person.handle, {
      id: user.id,
      handle: user.handle,
      displayName: user.displayName,
    })
  }

  return byHandle
}

async function seedStaff(passwordHash: string): Promise<void> {
  const staff = [
    { handle: 'roroadmin', name: 'Roro Admin', role: 'ADMIN' as const },
    { handle: 'rorosupport', name: 'Roro Support', role: 'SUPPORT' as const },
  ]

  for (const member of staff) {
    const email = `${member.handle}@demo.roro.example`
    await db.user.upsert({
      where: { handle: member.handle },
      update: { staffRole: member.role },
      create: {
        email,
        emailNormalized: normalizeEmail(email),
        emailVerifiedAt: daysAgo(400),
        passwordHash,
        handle: member.handle,
        handleDisplay: member.handle,
        handleConfusable: confusableKey(member.handle),
        displayName: member.name,
        role: 'BOTH',
        staffRole: member.role,
        status: 'ACTIVE',
        statusReason: DEMO_MARKER,
        createdAt: daysAgo(400),
        profile: { create: { tagline: 'Roro platform staff (demo)' } },
      },
    })
  }
}

// ---------------------------------------------------------------------------
// Assets
// ---------------------------------------------------------------------------

const PURPOSE_MIME = 'image/webp'

async function seedAssets(
  images: ImageAsset[],
  audio: AudioAsset[],
  users: Map<string, SeededUser>,
  fallbackOwnerId: string,
): Promise<Map<string, string>> {
  const assetIdByKey = new Map<string, string>()

  // Museum artwork is handled separately below: it carries provenance fields
  // instead of a generator seed, and has no owning demo account.
  for (const image of images.filter((entry) => entry.sourceType !== 'public-domain-museum')) {
    // Assets are keyed by their storage path, which is stable across re-seeds.
    const storageKey = image.path.replace(/^public\//, '')
    const ownerHandle = (image.seed ?? '').replace(/^(avatar|banner|service):/, '')
    const owner = users.get(ownerHandle)

    const asset = await db.asset.upsert({
      where: { storageKey },
      update: {},
      create: {
        ownerId: owner?.id ?? fallbackOwnerId,
        purpose: image.purpose as never,
        visibility: 'PUBLIC',
        status: 'READY',
        storageKey,
        storageBucket: 'demo-media',
        mimeType: PURPOSE_MIME,
        byteSize: image.byteSize,
        sha256: image.sha256,
        originalName: image.filename,
        width: image.width,
        height: image.height,
        sourceType: image.sourceType,
        licenceNote: image.licenceNote,
        metadata: { variant: image.variant },
        createdAt: daysAgo(120),
      },
    })
    assetIdByKey.set(`${image.purpose}:${image.seed}:${image.variant}`, asset.id)
  }

  // Real, public-domain artwork from the Art Institute of Chicago. Stored with
  // the artist, title and museum object page intact — a rights-documentation
  // platform crediting the maker of its own wallpaper.
  for (const art of images.filter((image) => image.sourceType === 'public-domain-museum')) {
    const storageKey = art.path.replace(/^public\//, '')
    const asset = await db.asset.upsert({
      where: { storageKey },
      update: {},
      create: {
        ownerId: fallbackOwnerId,
        purpose: 'COVER_IMAGE',
        visibility: 'PUBLIC',
        status: 'READY',
        storageKey,
        storageBucket: 'demo-media',
        mimeType: PURPOSE_MIME,
        byteSize: art.byteSize,
        sha256: art.sha256,
        originalName: art.filename,
        width: art.width,
        height: art.height,
        sourceType: art.sourceType,
        sourceUrl: (art as unknown as { sourceUrl?: string }).sourceUrl ?? null,
        sourceAuthor: (art as unknown as { sourceAuthor?: string }).sourceAuthor ?? null,
        licenceNote: art.licenceNote,
        createdAt: daysAgo(120),
      },
    })
    assetIdByKey.set(`PUBLIC_ART:${art.filename}`, asset.id)
  }

  for (const clip of audio) {
    const storageKey = clip.path.replace(/^public\//, '')
    const asset = await db.asset.upsert({
      where: { storageKey },
      update: {},
      create: {
        ownerId: fallbackOwnerId,
        purpose: 'AUDIO_PREVIEW',
        visibility: 'PUBLIC',
        status: 'READY',
        storageKey,
        storageBucket: 'demo-media',
        mimeType: 'audio/mp4',
        byteSize: clip.byteSize,
        sha256: clip.sha256,
        originalName: clip.filename,
        durationSeconds: clip.durationSeconds,
        sourceType: 'generated-local',
        licenceNote: clip.licenceNote,
        createdAt: daysAgo(120),
      },
    })
    assetIdByKey.set(`AUDIO_PREVIEW:${clip.slug}`, asset.id)
  }

  return assetIdByKey
}

// ---------------------------------------------------------------------------
// Licence templates
// ---------------------------------------------------------------------------

async function seedLicenceTemplates(): Promise<Map<string, string>> {
  const byKey = new Map<string, string>()
  for (const template of SYSTEM_LICENCE_TEMPLATES) {
    const row = await db.licenceTemplate.upsert({
      where: { key: template.key },
      update: {
        name: template.name,
        version: template.version,
        summary: template.summary,
        bodyMarkdown: template.bodyMarkdown,
      },
      create: {
        key: template.key,
        name: template.name,
        version: template.version,
        summary: template.summary,
        bodyMarkdown: template.bodyMarkdown,
        isSystem: true,
        isActive: true,
      },
    })
    byKey.set(template.key, row.id)
  }
  return byKey
}

// ---------------------------------------------------------------------------
// Tracks and licence options
// ---------------------------------------------------------------------------

/** Tier pricing in minor units, varied per track but bounded and sensible. */
const TIER_BASE_PRICES: Record<string, number> = {
  BASIC_MP3: 2900,
  PREMIUM_WAV: 4900,
  TRACKOUT_STEMS: 9900,
  UNLIMITED: 19900,
  EXCLUSIVE: 49900,
}

async function seedTracks(
  users: Map<string, SeededUser>,
  assets: Map<string, string>,
  audio: AudioAsset[],
  templates: Map<string, string>,
): Promise<Map<string, string>> {
  const audioBySlug = new Map(audio.map((a) => [a.slug, a]))
  const trackIdBySlug = new Map<string, string>()

  for (const [index, demo] of DEMO_TRACKS.entries()) {
    const producer = users.get(demo.producerHandle)
    if (!producer) continue

    const rng = rngFor(`trackseed:${demo.slug}`)
    const clip = audioBySlug.get(demo.slug)
    const artworkId = assets.get(`TRACK_ARTWORK:${demo.slug}:primary`)
    const previewId = assets.get(`AUDIO_PREVIEW:${demo.slug}`)

    // Counters are set from the play/save rows created later in this seed, so
    // they start at zero here and are reconciled at the end.
    const track = await db.track.upsert({
      where: { slug: demo.slug },
      update: {},
      create: {
        producerId: producer.id,
        slug: demo.slug,
        title: demo.title,
        description:
          `${demo.mood} ${demo.genre} at ${demo.bpm} BPM in ${demo.musicalKey}. ` +
          `Fictional demo track generated for the Roro environment.`,
        status: 'PUBLISHED',
        bpm: demo.bpm,
        musicalKey: demo.musicalKey,
        genre: demo.genre,
        mood: demo.mood,
        tags: demo.tags,
        instruments: [],
        isInstrumental: demo.isInstrumental,
        hasVocals: demo.hasVocals,
        sampleDeclaration: rng.pick([
          'NO_SAMPLES', 'NO_SAMPLES', 'ROYALTY_FREE_SAMPLES', 'CLEARED_SAMPLES',
        ] as const),
        durationSeconds: clip?.durationSeconds ?? 24,
        // Peaks come from the generator; never recomputed at read time.
        waveformPeaks: clip?.waveformPeaks ?? undefined,
        artworkAssetId: artworkId,
        previewAssetId: previewId,
        publishedAt: daysAgo(300 - index * 5),
        createdAt: daysAgo(310 - index * 5),
      },
    })
    trackIdBySlug.set(demo.slug, track.id)

    // 3–5 licence tiers per track, always including Basic and Premium.
    const tierCount = rng.int(3, 5)
    const tiers = SYSTEM_LICENCE_TEMPLATES.slice(0, tierCount)
    const priceJitter = rng.between(0.85, 1.35)

    for (const [position, template] of tiers.entries()) {
      const templateId = templates.get(template.key)
      if (!templateId) continue
      const base = TIER_BASE_PRICES[template.key] ?? 4900
      const priceMinor = Math.round((base * priceJitter) / 100) * 100

      await db.trackLicenceOption.upsert({
        where: { trackId_name: { trackId: track.id, name: template.name } },
        update: {},
        create: {
          trackId: track.id,
          templateId,
          name: template.name,
          description: template.summary,
          position,
          priceMinor,
          currency: 'EUR',
          fileFormats: template.suggested.fileFormats,
          includesStems: template.suggested.includesStems,
          isExclusive: template.isExclusive,
          distributionLimit: template.suggested.distributionLimit,
          streamLimit: template.suggested.streamLimit,
          videoLimit: template.suggested.videoLimit,
          radioStationLimit: template.suggested.radioStationLimit,
          allowsCommercialUse: template.suggested.allowsCommercialUse,
          allowsMonetizedVideo: template.suggested.allowsMonetizedVideo,
          allowsLivePerformance: template.suggested.allowsLivePerformance,
          allowsMusicVideo: template.suggested.allowsMusicVideo,
          allowsRadio: template.suggested.allowsRadio,
          allowsContentId: template.suggested.allowsContentId,
          termMonths: template.suggested.termMonths,
          territory: 'WORLDWIDE',
        },
      })
    }
  }

  return trackIdBySlug
}

// ---------------------------------------------------------------------------
// Social graph, plays, saves
// ---------------------------------------------------------------------------

async function seedSocialGraph(users: Map<string, SeededUser>): Promise<void> {
  const all = [...users.values()]

  for (const [index, user] of all.entries()) {
    const rng = rngFor(`follow:${user.handle}`)
    const targetCount = rng.int(3, 9)
    for (let i = 0; i < targetCount; i += 1) {
      const target = all[(index + 1 + i * 3) % all.length]
      if (target.id === user.id) continue
      await db.follow.upsert({
        where: { followerId_followingId: { followerId: user.id, followingId: target.id } },
        update: {},
        create: { followerId: user.id, followingId: target.id, createdAt: daysAgo(rng.int(1, 200)) },
      })
    }

    // Connections: a smaller, mutual-intent graph.
    for (let i = 0; i < rng.int(1, 4); i += 1) {
      const target = all[(index + 5 + i * 7) % all.length]
      if (target.id === user.id) continue
      await db.connection.upsert({
        where: { requesterId_addresseeId: { requesterId: user.id, addresseeId: target.id } },
        update: {},
        create: {
          requesterId: user.id,
          addresseeId: target.id,
          status: rng.bool(0.7) ? 'ACCEPTED' : 'PENDING',
          message: 'Would love to connect about a collaboration.',
          createdAt: daysAgo(rng.int(1, 150)),
        },
      })
    }
  }

  // Reconcile the denormalised counters against the rows actually created.
  for (const user of all) {
    const [followerCount, followingCount, trackCount] = await Promise.all([
      db.follow.count({ where: { followingId: user.id } }),
      db.follow.count({ where: { followerId: user.id } }),
      db.track.count({ where: { producerId: user.id, status: 'PUBLISHED' } }),
    ])
    await db.user.update({
      where: { id: user.id },
      data: { followerCount, followingCount, trackCount },
    })
  }
}

async function seedPlaysAndSaves(
  users: Map<string, SeededUser>,
  trackIds: Map<string, string>,
): Promise<void> {
  const listeners = [...users.values()]

  // Plays have no natural key to upsert on, so the seeded set is cleared first.
  // Without this a re-seed doubles every play count and the counters below
  // would drift away from reality on each run.
  await db.play.deleteMany({ where: { listenerKey: { startsWith: 'seed:' } } })

  for (const [slug, trackId] of trackIds) {
    const rng = rngFor(`plays:${slug}`)
    const playCount = rng.int(4, 40)

    for (let i = 0; i < playCount; i += 1) {
      const listener = listeners[(i * 5 + 3) % listeners.length]
      // Roughly a fifth of attempts fall short of the eligibility threshold —
      // a realistic spread rather than every request counting as a play.
      const eligible = rng.bool(0.8)
      const seconds = eligible ? rng.between(18, 24) : rng.between(1, 8)

      await db.play.create({
        data: {
          trackId,
          userId: rng.bool(0.7) ? listener.id : null,
          listenerKey: `seed:${listener.handle}:${i % 7}`,
          secondsPlayed: Number(seconds.toFixed(1)),
          isEligible: eligible,
          isUnique: eligible && i < listeners.length,
          rejectReason: eligible ? null : 'BELOW_MINIMUM_DURATION',
          source: rng.pick(['player', 'beat-card', 'storefront'] as const),
          createdAt: daysAgo(rng.int(0, 90)),
        },
      })
    }

    for (let i = 0; i < rng.int(0, 12); i += 1) {
      const saver = listeners[(i * 11 + 7) % listeners.length]
      await db.savedTrack.upsert({
        where: { userId_trackId: { userId: saver.id, trackId } },
        update: {},
        create: { userId: saver.id, trackId, createdAt: daysAgo(rng.int(1, 120)) },
      })
      await db.reaction.upsert({
        where: { userId_trackId: { userId: saver.id, trackId } },
        update: {},
        create: { userId: saver.id, target: 'TRACK', trackId, createdAt: daysAgo(rng.int(1, 120)) },
      })
    }

    // Counters must equal the rows that exist, not a plausible-looking number.
    const [eligiblePlays, uniquePlays, saveCount, likeCount] = await Promise.all([
      db.play.count({ where: { trackId, isEligible: true } }),
      db.play.count({ where: { trackId, isUnique: true } }),
      db.savedTrack.count({ where: { trackId } }),
      db.reaction.count({ where: { trackId } }),
    ])

    // Trending blends recent eligible activity with decay; recomputed by a job
    // in production, approximated deterministically here.
    const trendingScore = eligiblePlays * 1.0 + saveCount * 2.5 + likeCount * 1.5

    await db.track.update({
      where: { id: trackId },
      data: {
        playCount: eligiblePlays,
        uniquePlays,
        saveCount,
        likeCount,
        trendingScore,
        trendingScoreAt: BASE_DATE,
      },
    })
  }
}

// ---------------------------------------------------------------------------
// Services
// ---------------------------------------------------------------------------

async function seedServices(users: Map<string, SeededUser>): Promise<Map<string, string>> {
  const serviceIdBySlug = new Map<string, string>()

  for (const demo of DEMO_SERVICES) {
    const provider = users.get(demo.providerHandle)
    if (!provider) continue
    const rng = rngFor(`service:${demo.slug}`)

    const service = await db.service.upsert({
      where: { slug: demo.slug },
      update: {},
      create: {
        providerId: provider.id,
        slug: demo.slug,
        title: demo.title,
        category: demo.category,
        description:
          `${demo.category} by ${provider.displayName}. Fictional demo service. ` +
          `Typical turnaround and revisions are shown per package.`,
        status: 'ACTIVE',
        genres: demo.genres,
        deliveryDays: rng.int(3, 14),
        currency: 'EUR',
        createdAt: daysAgo(rng.int(30, 300)),
      },
    })

    const tiers = [
      { tier: 'BASIC' as const, name: 'Basic', price: rng.int(80, 140) * 100, days: rng.int(5, 10), revisions: 1 },
      { tier: 'STANDARD' as const, name: 'Standard', price: rng.int(160, 240) * 100, days: rng.int(4, 8), revisions: 2 },
      { tier: 'PREMIUM' as const, name: 'Premium', price: rng.int(280, 420) * 100, days: rng.int(3, 6), revisions: 4 },
    ]

    for (const tier of tiers) {
      await db.servicePackage.upsert({
        where: { serviceId_tier: { serviceId: service.id, tier: tier.tier } },
        update: {},
        create: {
          serviceId: service.id,
          tier: tier.tier,
          name: tier.name,
          description: `${tier.name} ${demo.category.toLowerCase()} package.`,
          priceMinor: tier.price,
          currency: 'EUR',
          deliveryDays: tier.days,
          revisions: tier.revisions,
          includesStems: tier.tier !== 'BASIC',
          deliverables:
            tier.tier === 'BASIC'
              ? ['Mixed WAV']
              : tier.tier === 'STANDARD'
                ? ['Mixed WAV', 'Instrumental', 'Stems']
                : ['Mixed WAV', 'Instrumental', 'Stems', 'Mastered master', 'Session file'],
        },
      })
    }

    // fromPriceMinor must match the cheapest active package.
    const cheapest = await db.servicePackage.findFirst({
      where: { serviceId: service.id, isActive: true },
      orderBy: { priceMinor: 'asc' },
      select: { priceMinor: true },
    })
    await db.service.update({
      where: { id: service.id },
      data: { fromPriceMinor: cheapest?.priceMinor ?? 0 },
    })

    serviceIdBySlug.set(demo.slug, service.id)
  }

  return serviceIdBySlug
}

// ---------------------------------------------------------------------------
// Posts
// ---------------------------------------------------------------------------

async function seedPosts(
  users: Map<string, SeededUser>,
  trackIds: Map<string, string>,
): Promise<void> {
  const people = [...users.values()]
  const trackList = [...trackIds.entries()]

  // Posts carry no natural key either. Clearing the authored set (comments and
  // reactions cascade) keeps a re-seed from stacking duplicate feed items.
  await db.post.deleteMany({ where: { authorId: { in: people.map((p) => p.id) } } })

  const bodies = [
    'New beat up on the storefront. Warm keys, lots of space for vocals.',
    'Open for two mixing projects this month. Send me your roughs.',
    'Finished a session today that started as a voice note. Love this job.',
    'Looking for a vocalist for a downtempo R&B idea. Berlin or remote.',
    'Spent the week rebuilding my drum bus. Everything hits harder now.',
    'Three collaboration slots open for the autumn. Tell me what you are making.',
    'Released a small pack of loops from an old session. All original.',
    'Mastering turnaround is down to 48 hours this month.',
    'Reworked an older instrumental into something much slower.',
    'Happy to trade feedback on arrangements if anyone wants a second ear.',
  ]

  for (let i = 0; i < 20; i += 1) {
    const rng = rngFor(`post:${i}`)
    const author = people[i % people.length]
    const attachTrack = i % 3 === 0 && trackList.length > 0
    const [, trackId] = attachTrack ? trackList[i % trackList.length] : [null, null]

    const post = await db.post.create({
      data: {
        authorId: author.id,
        kind: attachTrack ? 'NEW_TRACK' : rng.pick(['TEXT', 'UPDATE', 'COLLAB_REQUEST', 'AVAILABILITY'] as const),
        visibility: 'PUBLIC',
        body: bodies[i % bodies.length],
        trackId: trackId ?? undefined,
        genres: [],
        createdAt: daysAgo(rng.int(1, 60)),
      },
    })

    for (let c = 0; c < rng.int(0, 4); c += 1) {
      const commenter = people[(i + c * 3 + 1) % people.length]
      await db.comment.create({
        data: {
          authorId: commenter.id,
          postId: post.id,
          body: rng.pick([
            'This is great.',
            'Sent you a message.',
            'What BPM is this sitting at?',
            'Would love to work on something together.',
          ]),
          createdAt: daysAgo(rng.int(0, 30)),
        },
      })
    }

    for (let r = 0; r < rng.int(0, 9); r += 1) {
      const reactor = people[(i + r * 5 + 2) % people.length]
      await db.reaction.upsert({
        where: { userId_postId: { userId: reactor.id, postId: post.id } },
        update: {},
        create: { userId: reactor.id, target: 'POST', postId: post.id },
      })
    }

    const [likeCount, commentCount] = await Promise.all([
      db.reaction.count({ where: { postId: post.id } }),
      db.comment.count({ where: { postId: post.id } }),
    ])
    await db.post.update({ where: { id: post.id }, data: { likeCount, commentCount } })
  }
}

// ---------------------------------------------------------------------------
// Platform configuration
// ---------------------------------------------------------------------------

async function seedPlatformConfig(): Promise<void> {
  const flags = [
    ['SOCIAL_FEED', 'Public and following feeds', true, 100],
    ['AUDIO_FINGERPRINTING', 'Automated audio matching', false, 0],
    ['VIDEO_CALLS', 'In-project video calls', false, 0],
    ['DAC7_EXPORT', 'DAC7 seller reporting export', false, 0],
    ['ADVANCED_ANALYTICS', 'Extended producer analytics', true, 50],
    ['EXCLUSIVE_LICENSES', 'Exclusive licence sales', true, 100],
    ['CREATOR_VERIFICATION', 'Creator verification workflow', false, 0],
  ] as const

  for (const [key, description, isEnabled, rolloutPercent] of flags) {
    await db.featureFlag.upsert({
      where: { key },
      update: {},
      create: { key, description, isEnabled, rolloutPercent },
    })
  }

  const reserved = [
    ['admin', 'Platform route'], ['support', 'Platform route'], ['roro', 'Brand'],
    ['api', 'Platform route'], ['beats', 'Platform route'], ['settings', 'Platform route'],
    ['official', 'Impersonation risk'], ['security', 'Impersonation risk'],
  ]
  for (const [handle, reason] of reserved) {
    await db.reservedHandle.upsert({ where: { handle }, update: {}, create: { handle, reason } })
  }

  await db.promoCode.upsert({
    where: { code: 'WELCOME10' },
    update: {},
    create: {
      code: 'WELCOME10',
      description: '10% off your first licence',
      percentOff: 10,
      minSubtotalMinor: 2000,
      maxRedemptions: 500,
      isActive: true,
    },
  })

  // VAT mechanics only — real treatment needs professional review.
  const taxRules = [
    ['DE', 1900, 'German VAT'], ['GB', 2000, 'UK VAT'], ['NL', 2100, 'Dutch VAT'],
    ['FR', 2000, 'French VAT'], ['IE', 2300, 'Irish VAT'],
  ] as const
  for (const [countryCode, rateBps, label] of taxRules) {
    await db.taxRule.upsert({
      where: { countryCode_appliesTo: { countryCode, appliesTo: 'ALL' } },
      update: {},
      create: { countryCode, rateBps, label, appliesTo: 'ALL' },
    })
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  console.log('\n  Roro demo seed')
  console.log('  ─────────────────────────────────────────────')
  console.log('  All people, tracks and transactions below are FICTIONAL.')
  console.log('  Accounts are marked as demo data in statusReason.\n')

  const { images, audio } = await loadManifests()
  console.log(`  Manifests: ${images.length} images, ${audio.length} audio previews`)

  const passwordHash = await hashPassword(process.env.SEED_DEMO_PASSWORD ?? 'RoroDemo!2026')

  await seedStaff(passwordHash)
  const users = await seedUsers([...DEMO_PRODUCERS, ...DEMO_ARTISTS], passwordHash)
  console.log(`  Users: ${users.size} + 2 staff`)

  const firstUser = [...users.values()][0]
  const assets = await seedAssets(images, audio, users, firstUser.id)
  console.log(`  Assets: ${assets.size}`)

  const templates = await seedLicenceTemplates()
  const trackIds = await seedTracks(users, assets, audio, templates)
  console.log(`  Tracks: ${trackIds.size} with licence options`)

  await seedSocialGraph(users)
  await seedPlaysAndSaves(users, trackIds)
  const services = await seedServices(users)
  console.log(`  Services: ${services.size}`)

  await seedPosts(users, trackIds)
  await seedPlatformConfig()

  // --- Commercial and collaboration history -------------------------------
  // Cleared first: these rows have no natural key, so re-running would stack
  // duplicate orders, projects and rights records on every seed.
  const allUsers = [...users.values()]
  const artists = DEMO_ARTISTS.map((a) => users.get(a.handle)).filter(
    (u): u is NonNullable<typeof u> => Boolean(u),
  )
  const producerUsers = DEMO_PRODUCERS.map((p) => users.get(p.handle)).filter(
    (u): u is NonNullable<typeof u> => Boolean(u),
  )

  await clearCommercialData(db, allUsers.map((u) => u.id))

  const collaboration = await seedConversations(db, artists, producerUsers)
  const serviceIdByHandle = new Map(
    (
      await db.service.findMany({
        where: { status: 'ACTIVE' },
        select: { id: true, provider: { select: { handle: true } } },
      })
    ).map((s) => [s.provider.handle, s.id]),
  )
  const offers = await seedCustomOffers(db, collaboration.conversations, serviceIdByHandle)
  const conversationIdByOfferId = new Map(
    offers.map((offer) => [offer.id, offer.conversationId]),
  )

  const plans = await buildProjectPlans(
    db,
    artists,
    producerUsers,
    offers,
    serviceIdByHandle,
    conversationIdByOfferId,
  )
  const projectResult = await seedProjects(db, plans)
  const messageCounts = await reconcileConversations(db, collaboration.conversations)

  const seedRng = rngFor('commerce')
  const orderResult = await seedOrders(db, artists, seedRng)
  const rightsCount = await seedRightsRecords(
    db,
    orderResult.licences,
    projectResult.projectIds,
    plans,
  )
  const chain = await verifyRightsChain(db)

  const reviewCount = await seedReviews(db, plans, projectResult.projectIds, seedRng)
  const disputeCount = await seedDispute(db)
  const copyrightCount = await seedCopyrightReport(db)
  const notificationCount = await seedNotifications(db, allUsers, seedRng)
  const dailyStatCount = await seedDailyStats(db, producerUsers)

  console.log(
    `  Commerce: ${orderResult.orders} orders, ${orderResult.licences.length} licences, ` +
      `${projectResult.projects} projects, ${reviewCount} reviews`,
  )
  console.log(
    `  Rights chain: ${chain.ok ? 'PASS' : `FAIL — ${chain.failure}`} (${chain.checked} records verified)`,
  )
  if (!chain.ok) process.exitCode = 1

  // Search and autocomplete read SearchDocument, not the source tables, so the
  // index has to be built or the demo environment looks like it has no data.
  const indexed = await reindexAll('system', db)
  console.log(
    `  Search index: ${indexed.people} people, ${indexed.beats} beats, ${indexed.services} services`,
  )

  // Attach avatars and banners now that both users and assets exist.
  // Banners use the real paintings where one is available, so a storefront is
  // fronted by actual art rather than another generated gradient.
  const artKeys = [...assets.keys()].filter((key) => key.startsWith('PUBLIC_ART:')).sort()
  let artIndex = 0

  for (const [handle, user] of users) {
    const avatarId = assets.get(`AVATAR:${handle}:primary`)
    const artKey = artKeys.length > 0 ? artKeys[artIndex++ % artKeys.length] : null
    const bannerId =
      (artKey ? assets.get(artKey) : undefined) ?? assets.get(`COVER_IMAGE:${handle}:primary`)
    if (!avatarId && !bannerId) continue
    await db.profile.update({
      where: { userId: user.id },
      data: {
        ...(avatarId ? { avatarAssetId: avatarId } : {}),
        ...(bannerId ? { bannerAssetId: bannerId } : {}),
      },
    }).catch(() => undefined)
  }

  const counts = {
    users: await db.user.count(),
    profiles: await db.profile.count(),
    assets: await db.asset.count(),
    tracks: await db.track.count(),
    licenceOptions: await db.trackLicenceOption.count(),
    services: await db.service.count(),
    servicePackages: await db.servicePackage.count(),
    follows: await db.follow.count(),
    connections: await db.connection.count(),
    posts: await db.post.count(),
    comments: await db.comment.count(),
    plays: await db.play.count(),
    savedTracks: await db.savedTrack.count(),
    featureFlags: await db.featureFlag.count(),
  }

  console.log('\n  Row counts')
  console.log('  ─────────────────────────────────────────────')
  for (const [model, count] of Object.entries(counts)) {
    console.log(`  ${model.padEnd(20)} ${String(count).padStart(6)}`)
  }

  console.log('\n  Demo credentials')
  console.log('  ─────────────────────────────────────────────')
  console.log(`  Producer  novasound@demo.roro.example`)
  console.log(`  Artist    senablue@demo.roro.example`)
  console.log(`  Admin     roroadmin@demo.roro.example`)
  console.log(`  Password  ${process.env.SEED_DEMO_PASSWORD ?? 'RoroDemo!2026'}\n`)
}

main()
  .catch((error: unknown) => {
    console.error('Seed failed:', error)
    process.exitCode = 1
  })
  .finally(() => {
    void db.$disconnect()
  })

export type { Prisma }
