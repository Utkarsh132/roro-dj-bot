import 'server-only'
import type { SessionUser } from '@/lib/auth'
import { db, type DbClient } from '@/lib/db'
import { badRequest } from '@/lib/errors'
import { analyseLyrics, MIN_LYRIC_LENGTH, type LyricAnalysis } from '@/lib/lyrics'

/**
 * Match written lyrics to beats and producers already on the platform.
 *
 * Every match carries the reasons that produced it, and the reasons are facts
 * about the catalogue — this beat's BPM sits in the estimated range, this
 * producer has released in this genre. Nothing here is a prediction dressed as
 * a certainty, and nothing is generated: the lyrics are never sent anywhere and
 * are not stored.
 */

export interface BeatMatch {
  trackId: string
  slug: string
  title: string
  producerHandle: string
  producerName: string
  bpm: number | null
  musicalKey: string | null
  genre: string | null
  mood: string | null
  artworkAssetId: string | null
  previewAssetId: string | null
  fromPriceMinor: number | null
  currency: string | null
  /** 0–100. A relative ranking, not a probability. */
  score: number
  reasons: string[]
}

export interface ProducerMatch {
  handle: string
  displayName: string
  city: string | null
  avatarAssetId: string | null
  followerCount: number
  trackCount: number
  /** Credits that make them relevant, drawn from real released work. */
  reasons: string[]
  matchingTrackTitles: string[]
  score: number
}

export interface LyricMatchResult {
  analysis: LyricAnalysis
  beats: BeatMatch[]
  producers: ProducerMatch[]
  /** Stated plainly in the UI so nobody mistakes this for generation. */
  limitations: string[]
}

const LIMITATIONS = [
  'Roro does not generate music. Nothing here writes, sings or produces a track from your words.',
  'Matching is based on measurable things — syllable density, mood words, and the BPM, key and genre already recorded against each beat.',
  'Tempo is an estimate from a range, not a reading of your delivery. A slower flow over a faster beat is a normal choice.',
  'This match runs entirely on RORO. Your lyrics are analysed in this request and are not stored, indexed or sent anywhere.',
  // Scoped rather than dropped: the sentence above used to promise that nothing
  // ever leaves the server, and the assistant and YouTube panels made that
  // untrue. A privacy claim that is true of one panel and false of the next is
  // worse than no claim, so both halves are stated.
  'The assistant panels are separate and opt-in. Reading your lyrics with the assistant, or asking it a question, sends them to OpenAI for that request — nothing is sent until you press the button.',
]

export async function matchLyrics(
  actor: SessionUser | null,
  lyrics: string,
  client: DbClient = db,
): Promise<LyricMatchResult> {
  if (lyrics.trim().length < MIN_LYRIC_LENGTH) {
    throw badRequest(`Paste at least ${MIN_LYRIC_LENGTH} characters so there is something to work with.`)
  }

  const analysis = analyseLyrics(lyrics)
  const topMoods = analysis.moods.map((entry) => entry.mood)
  const genres = analysis.suggestedGenres

  // A generous BPM window: half and double time are both musically valid, so a
  // 70 BPM lyric genuinely suits a 140 BPM beat.
  const { min, max } = analysis.bpmRange
  const windows = [
    { min, max },
    { min: Math.round(min * 2 * 0.92), max: Math.round(max * 2 * 1.08) },
    { min: Math.round((min / 2) * 0.92), max: Math.round((max / 2) * 1.08) },
  ]

  const candidates = await client.track.findMany({
    where: {
      status: 'PUBLISHED',
      deletedAt: null,
      previewAssetId: { not: null },
      OR: [
        ...windows.map((window) => ({ bpm: { gte: window.min, lte: window.max } })),
        ...(genres.length > 0 ? [{ genre: { in: genres } }] : []),
        ...(topMoods.length > 0 ? [{ mood: { in: topMoods } }] : []),
      ],
    },
    take: 120,
    select: {
      id: true,
      slug: true,
      title: true,
      bpm: true,
      musicalKey: true,
      genre: true,
      mood: true,
      artworkAssetId: true,
      previewAssetId: true,
      playCount: true,
      saveCount: true,
      producer: { select: { handle: true, displayName: true } },
      licenceOptions: {
        where: { isActive: true },
        orderBy: { priceMinor: 'asc' },
        take: 1,
        select: { priceMinor: true, currency: true },
      },
    },
  })

  const beats: BeatMatch[] = candidates
    .map((track) => {
      let score = 0
      const reasons: string[] = []

      if (track.bpm !== null) {
        if (track.bpm >= min && track.bpm <= max) {
          score += 45
          reasons.push(`${track.bpm} BPM sits in the ${min}–${max} range your syllable density suggests`)
        } else if (track.bpm >= min * 2 * 0.92 && track.bpm <= max * 2 * 1.08) {
          score += 28
          reasons.push(`${track.bpm} BPM works as double time over your flow`)
        } else if (track.bpm >= (min / 2) * 0.92 && track.bpm <= (max / 2) * 1.08) {
          score += 24
          reasons.push(`${track.bpm} BPM works as half time under your flow`)
        }
      }

      const genreIndex = track.genre ? genres.indexOf(track.genre) : -1
      if (genreIndex >= 0) {
        score += 30 - genreIndex * 4
        reasons.push(`${track.genre} is a natural fit for how these lyrics are written`)
      }

      if (track.mood && topMoods.includes(track.mood)) {
        const moodEntry = analysis.moods.find((entry) => entry.mood === track.mood)
        score += 25
        reasons.push(
          moodEntry && moodEntry.matched.length > 0
            ? `Mood is ${track.mood.toLowerCase()} — your lyrics use “${moodEntry.matched.slice(0, 3).join('”, “')}”`
            : `Mood is ${track.mood.toLowerCase()}`,
        )
      }

      // A small nudge from real activity, capped so a popular beat cannot
      // outrank a genuinely better musical fit.
      score += Math.min(8, Math.log10(track.playCount + 1) * 4)

      return {
        trackId: track.id,
        slug: track.slug,
        title: track.title,
        producerHandle: track.producer.handle,
        producerName: track.producer.displayName,
        bpm: track.bpm,
        musicalKey: track.musicalKey,
        genre: track.genre,
        mood: track.mood,
        artworkAssetId: track.artworkAssetId,
        previewAssetId: track.previewAssetId,
        fromPriceMinor: track.licenceOptions[0]?.priceMinor ?? null,
        currency: track.licenceOptions[0]?.currency ?? null,
        score: Math.round(Math.min(100, score)),
        reasons,
      }
    })
    // A match with no stated reason is noise, so it is dropped rather than
    // padded out to fill the grid.
    .filter((match) => match.reasons.length > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 12)

  const producers = await rankProducers(analysis, beats, client)

  return { analysis, beats, producers, limitations: LIMITATIONS }
}

/**
 * Producers worth talking to.
 *
 * Ranked on released work and credits that actually exist — a producer appears
 * because of tracks they made, never because of an affinity we invented.
 */
async function rankProducers(
  analysis: LyricAnalysis,
  beats: BeatMatch[],
  client: DbClient,
): Promise<ProducerMatch[]> {
  const genres = analysis.suggestedGenres
  const moods = analysis.moods.map((entry) => entry.mood)
  if (genres.length === 0 && moods.length === 0) return []

  const rows = await client.user.findMany({
    where: {
      role: { in: ['PRODUCER', 'BOTH'] },
      status: 'ACTIVE',
      deletedAt: null,
      tracks: {
        some: {
          status: 'PUBLISHED',
          deletedAt: null,
          OR: [
            ...(genres.length > 0 ? [{ genre: { in: genres } }] : []),
            ...(moods.length > 0 ? [{ mood: { in: moods } }] : []),
          ],
        },
      },
    },
    take: 40,
    select: {
      handle: true,
      displayName: true,
      followerCount: true,
      trackCount: true,
      profile: { select: { city: true, avatarAssetId: true, availability: true } },
      tracks: {
        where: { status: 'PUBLISHED', deletedAt: null },
        select: { title: true, genre: true, mood: true },
        take: 40,
      },
      credits: {
        select: { role: true },
        take: 20,
      },
    },
  })

  const boosted = new Set(beats.slice(0, 6).map((beat) => beat.producerHandle))

  return rows
    .map((producer) => {
      const reasons: string[] = []
      const titles: string[] = []
      let score = 0

      const genreHits = producer.tracks.filter((t) => t.genre && genres.includes(t.genre))
      if (genreHits.length > 0) {
        const list = [...new Set(genreHits.map((t) => t.genre))].slice(0, 2).join(' and ')
        score += Math.min(40, genreHits.length * 10)
        reasons.push(`Has released ${genreHits.length} ${list} track${genreHits.length === 1 ? '' : 's'}`)
        titles.push(...genreHits.slice(0, 3).map((t) => t.title))
      }

      const moodHits = producer.tracks.filter((t) => t.mood && moods.includes(t.mood))
      if (moodHits.length > 0) {
        score += Math.min(25, moodHits.length * 8)
        reasons.push(
          `Works in ${[...new Set(moodHits.map((t) => t.mood))].slice(0, 2).join(' and ')?.toLowerCase()} territory`,
        )
        for (const track of moodHits.slice(0, 2)) {
          if (!titles.includes(track.title)) titles.push(track.title)
        }
      }

      if (producer.credits.length > 0) {
        const roles = [...new Set(producer.credits.map((c) => c.role.replace(/_/g, ' ').toLowerCase()))]
        // Credits are self-declared unless separately confirmed, and the wording
        // says so rather than implying the platform verified them.
        reasons.push(`Credited on other work as ${roles.slice(0, 3).join(', ')} (self-reported)`)
        score += 6
      }

      if (producer.profile?.availability === 'AVAILABLE') {
        score += 10
        reasons.push('Marked available for work right now')
      }

      if (boosted.has(producer.handle)) score += 12

      return {
        handle: producer.handle,
        displayName: producer.displayName,
        city: producer.profile?.city ?? null,
        avatarAssetId: producer.profile?.avatarAssetId ?? null,
        followerCount: producer.followerCount,
        trackCount: producer.trackCount,
        reasons,
        matchingTrackTitles: titles.slice(0, 3),
        score: Math.round(Math.min(100, score)),
      }
    })
    .filter((match) => match.reasons.length > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)
}
