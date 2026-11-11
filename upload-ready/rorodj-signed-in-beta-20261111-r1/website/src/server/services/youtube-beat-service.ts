import 'server-only'
import type { LyricAnalysis } from '@/lib/lyrics'
import type { LyricRecognition } from './lyric-recognition-service'
import { searchVideos, youtubeConfigured, type YoutubeVideo } from '@/lib/youtube'

/**
 * Beats on YouTube that plausibly fit a lyric.
 *
 * This deliberately sits *outside* the catalogue match. Everything under "Beats
 * that fit" is a real listing on RORO with a licence attached and an invoice at
 * the end of it. Everything here is somebody else's upload, found by keyword,
 * with no licence RORO can vouch for — which is why it is a separate panel with
 * its own warning rather than more rows in the same grid.
 *
 * The ranking is stated in the same form as the catalogue one: every result
 * carries the reasons it is there, drawn from facts about the video (its title,
 * its duration, its view count), so a writer can disagree with it.
 */

export interface YoutubeBeatMatch {
  videoId: string
  title: string
  channelTitle: string
  url: string
  thumbnailUrl: string | null
  durationSeconds: number | null
  viewCount: number | null
  /** 0–100. A relative ranking within this result set, not a probability. */
  score: number
  reasons: string[]
}

export interface YoutubeBeatResult {
  /** The query actually sent to YouTube, shown so the writer can adjust it. */
  query: string
  videos: YoutubeBeatMatch[]
  warnings: string[]
}

export interface BeatQueryInput {
  analysis: LyricAnalysis
  recognition: LyricRecognition | null
}

const WARNINGS = [
  'These are third-party YouTube uploads found by keyword. RORO has not checked who made them, whether they are still licensed, or whether they are free to use.',
  'A "free" or "no copyright" beat in a video title is a claim by the uploader, not a licence. Get the terms in writing from whoever uploaded it before you release anything over it.',
  'Nothing here is a rights clearance, and none of it is GEMA-checked. The beats under “Beats that fit” are the ones RORO can put a licence and an invoice behind.',
]

/**
 * Turn a reading of the lyric into the phrase a producer would actually type.
 *
 * "type beat" is in every query on purpose: it is the convention beat uploaders
 * title their videos with, and without it a music-category search returns the
 * released songs a lyric resembles rather than instrumentals to write over.
 */
export function buildBeatQuery({ analysis, recognition }: BeatQueryInput): string {
  const parts: string[] = []

  const mood = recognition?.moods[0] ?? analysis.moods[0]?.mood.toLowerCase()
  if (mood) parts.push(mood)

  const genre = recognition?.genres[0] ?? analysis.suggestedGenres[0]
  if (genre) parts.push(genre.toLowerCase())

  // German-language lyrics want German-scene search terms; "deutschrap type
  // beat" is a real and heavily used tag, "german hip-hop type beat" is not.
  const isGerman = (recognition?.language ?? '').toLowerCase().startsWith('german')
  if (isGerman && recognition?.vocalStyle === 'rapped') parts.push('deutschrap')

  parts.push('type beat')

  const bpmRange = recognition?.bpmRange ?? analysis.bpmRange
  const bpm = Math.round((bpmRange.min + bpmRange.max) / 2)
  parts.push(`${bpm} bpm`)

  // One keyword from the model, if it adds something the mood and genre did not.
  const extra = (recognition?.searchKeywords ?? []).find(
    (keyword) => !parts.some((part) => part.includes(keyword) || keyword.includes(part)),
  )
  if (extra) parts.push(extra)

  return [...new Set(parts)].join(' ').slice(0, 120)
}

/** Language hints for the search itself, kept separate from the query text. */
function localeFor(recognition: LyricRecognition | null): string | undefined {
  const language = (recognition?.language ?? '').toLowerCase()
  if (language.startsWith('german')) return 'de'
  if (language.startsWith('english')) return 'en'
  if (language.startsWith('turkish')) return 'tr'
  if (language.startsWith('french')) return 'fr'
  if (language.startsWith('spanish')) return 'es'
  return undefined
}

const BEAT_WORDS = ['type beat', 'instrumental', 'beat', 'prod.', 'prod ', 'freestyle beat']
const NOT_A_BEAT_WORDS = ['reaction', 'tutorial', 'how to', 'lyrics', 'official video', 'live at']
const TITLE_BPM = /\b(\d{2,3})\s*bpm\b/

/**
 * Does anything about this title claim it is an instrumental?
 *
 * Applied before scoring rather than as one signal among many, because the
 * weaker signals — a sensible duration, a healthy view count — are true of most
 * videos on YouTube. Without this gate a three-minute upload of anything
 * qualifies on length alone and arrives labelled "one beat, not a compilation",
 * which is a confident sentence about nothing.
 *
 * Songs are not titled with their BPM; instrumentals are. That makes a tempo in
 * the title a claim of the same kind as the word "instrumental".
 */
function looksLikeABeat(title: string): boolean {
  return BEAT_WORDS.some((word) => title.includes(word)) || TITLE_BPM.test(title)
}

export function rankBeatVideos(
  videos: YoutubeVideo[],
  input: BeatQueryInput,
): YoutubeBeatMatch[] {
  const bpmRange = input.recognition?.bpmRange ?? input.analysis.bpmRange
  const moods = input.recognition?.moods ?? input.analysis.moods.map((m) => m.mood.toLowerCase())
  const genres = (input.recognition?.genres ?? input.analysis.suggestedGenres).map((g) =>
    g.toLowerCase(),
  )

  return videos
    .filter((video) => looksLikeABeat(video.title.toLowerCase()))
    .map((video) => {
      const title = video.title.toLowerCase()
      const reasons: string[] = []
      let score = 0

      if (BEAT_WORDS.some((word) => title.includes(word))) {
        score += 35
        reasons.push(`Titled as an instrumental, not a finished song`)
      }

      // A BPM in the title is the strongest signal available, because it is the
      // uploader's own measurement rather than anyone's estimate.
      const titleBpm = TITLE_BPM.exec(title)
      if (titleBpm) {
        const value = Number(titleBpm[1])
        if (value >= bpmRange.min && value <= bpmRange.max) {
          score += 30
          reasons.push(`${value} BPM, inside the ${bpmRange.min}–${bpmRange.max} range your lines suggest`)
        } else if (
          (value >= bpmRange.min * 2 * 0.92 && value <= bpmRange.max * 2 * 1.08) ||
          (value >= (bpmRange.min / 2) * 0.92 && value <= (bpmRange.max / 2) * 1.08)
        ) {
          score += 18
          reasons.push(`${value} BPM, which works as half or double time over your flow`)
        }
      }

      const genreHit = genres.find((genre) => genre.length > 2 && title.includes(genre))
      if (genreHit) {
        score += 15
        reasons.push(`Tagged ${genreHit}`)
      }

      const moodHit = moods.find((mood) => mood.length > 3 && title.includes(mood))
      if (moodHit) {
        score += 12
        reasons.push(`Described as ${moodHit}`)
      }

      if (video.durationSeconds !== null) {
        if (video.durationSeconds >= 100 && video.durationSeconds <= 420) {
          score += 10
          reasons.push(`${Math.round(video.durationSeconds / 60)} minutes — one beat, not a compilation`)
        } else if (video.durationSeconds > 900) {
          // A one-hour upload is a mix or a loop pack. It is not something you
          // write a three-minute song over.
          score -= 45
        }
      }

      if (NOT_A_BEAT_WORDS.some((word) => title.includes(word))) score -= 40

      // A small nudge from reach, capped so a viral upload cannot outrank a
      // better fit — the same cap the catalogue ranking uses on play count.
      if (video.viewCount !== null) score += Math.min(8, Math.log10(video.viewCount + 1) * 2)

      return {
        videoId: video.videoId,
        title: video.title,
        channelTitle: video.channelTitle,
        url: video.url,
        thumbnailUrl: video.thumbnailUrl,
        durationSeconds: video.durationSeconds,
        viewCount: video.viewCount,
        score: Math.round(Math.max(0, Math.min(100, score))),
        reasons,
      }
    })
    .filter((match) => match.reasons.length > 0 && match.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 6)
}

export function youtubeBeatsAvailable(): boolean {
  return youtubeConfigured()
}

export async function findYoutubeBeats(input: BeatQueryInput): Promise<YoutubeBeatResult> {
  const query = buildBeatQuery(input)
  const videos = await searchVideos(query, {
    maxResults: 20,
    regionCode: 'DE',
    relevanceLanguage: localeFor(input.recognition),
  })

  return { query, videos: rankBeatVideos(videos, input), warnings: WARNINGS }
}
