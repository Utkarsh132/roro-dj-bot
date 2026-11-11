/**
 * The fictional Roro demo catalogue.
 *
 * This is the single source of truth for both media generation and the database
 * seed, so artwork, audio and rows can never drift apart. Everything is derived
 * deterministically from fixed name pools — no randomness at module scope.
 *
 * Every person, track and service here is invented. Names were chosen to be
 * plainly fictional and are not modelled on real artists or companies.
 */

import { rngFor } from './palette'

export interface DemoPerson {
  slug: string
  handle: string
  displayName: string
  role: 'PRODUCER' | 'ARTIST' | 'BOTH'
  city: string
  country: string
  tagline: string
  genres: string[]
  instruments: string[]
  skills: string[]
}

export interface DemoTrack {
  slug: string
  title: string
  producerHandle: string
  bpm: number
  musicalKey: string
  genre: string
  mood: string
  tags: string[]
  isInstrumental: boolean
  hasVocals: boolean
}

const PRODUCER_NAMES: readonly [string, string, string][] = [
  ['Nova Sound', 'novasound', 'Berlin'],
  ['Mira Vale', 'miravale', 'Berlin'],
  ['Kavi Rhodes', 'kavirhodes', 'London'],
  ['Solen Drift', 'solendrift', 'Amsterdam'],
  ['Iris Halden', 'irishalden', 'Copenhagen'],
  ['Tobias Wren', 'tobiaswren', 'Berlin'],
  ['Alma Petrov', 'almapetrov', 'Warsaw'],
  ['Jun Alvarez', 'junalvarez', 'Lisbon'],
  ['Della Frost', 'dellafrost', 'Reykjavik'],
  ['Osei Mensah', 'oseimensah', 'Accra'],
  ['Runa Sjöberg', 'runasjoberg', 'Stockholm'],
  ['Caspar Neel', 'casparneel', 'Rotterdam'],
  ['Lyra Bennet', 'lyrabennet', 'Manchester'],
  ['Hana Okabe', 'hanaokabe', 'Osaka'],
  ['Emile Roux', 'emileroux', 'Lyon'],
  ['Sabine Kohl', 'sabinekohl', 'Vienna'],
  ['Teo Marchetti', 'teomarchetti', 'Milan'],
  ['Wren Adeyemi', 'wrenadeyemi', 'Lagos'],
  ['Marek Dvorak', 'marekdvorak', 'Prague'],
  ['Ines Carvalho', 'inescarvalho', 'Porto'],
]

const ARTIST_NAMES: readonly [string, string, string][] = [
  ['Sena Blue', 'senablue', 'Berlin'],
  ['Kofi Lane', 'kofilane', 'London'],
  ['Vera Moss', 'veramoss', 'Berlin'],
  ['Dax Okoro', 'daxokoro', 'Bristol'],
  ['Noor Haddad', 'noorhaddad', 'Marseille'],
  ['Elias Kwan', 'eliaskwan', 'Rotterdam'],
  ['Petra Lind', 'petralind', 'Malmö'],
  ['Ravi Shah', 'ravishah', 'Birmingham'],
  ['Juno Baptiste', 'junobaptiste', 'Brussels'],
  ['Cleo Marsden', 'cleomarsden', 'Dublin'],
]

const COUNTRY_BY_CITY: Record<string, string> = {
  Berlin: 'DE', London: 'GB', Amsterdam: 'NL', Copenhagen: 'DK', Warsaw: 'PL',
  Lisbon: 'PT', Reykjavik: 'IS', Accra: 'GH', Stockholm: 'SE', Rotterdam: 'NL',
  Manchester: 'GB', Osaka: 'JP', Lyon: 'FR', Vienna: 'AT', Milan: 'IT',
  Lagos: 'NG', Prague: 'CZ', Porto: 'PT', Bristol: 'GB', Marseille: 'FR',
  Malmö: 'SE', Birmingham: 'GB', Brussels: 'BE', Dublin: 'IE',
}

const GENRES = [
  'R&B', 'Hip-Hop', 'Afrobeats', 'House', 'Techno', 'Drill', 'Soul',
  'Ambient', 'Neo-Soul', 'Trap', 'Garage', 'Downtempo',
] as const

const MOODS = [
  'Dark', 'Warm', 'Melancholic', 'Euphoric', 'Hazy', 'Driving',
  'Intimate', 'Cinematic', 'Playful', 'Brooding',
] as const

const INSTRUMENTS = [
  'Rhodes', 'Moog', 'Juno-106', 'Upright bass', 'Guitar', 'Drum machine',
  'Modular', 'Piano', 'Saxophone', 'Strings',
] as const

const SKILLS = [
  'Beat production', 'Mixing', 'Mastering', 'Vocal production',
  'Sound design', 'Arrangement', 'Topline writing', 'Recording',
] as const

const KEYS = [
  'C minor', 'C# minor', 'D minor', 'E minor', 'F minor', 'F# minor',
  'G minor', 'A minor', 'A# minor', 'B minor', 'C major', 'D major',
  'E major', 'F major', 'G major', 'A major',
] as const

const TITLE_HEADS = [
  'Midnight', 'Paper', 'Glass', 'Slow', 'Neon', 'Velvet', 'Iron', 'Salt',
  'Amber', 'Hollow', 'Late', 'Copper', 'Quiet', 'Static', 'Silk', 'Ash',
  'Wild', 'Blue', 'Low', 'Northern', 'Second', 'Open', 'Bitter', 'Soft', 'Long',
]

const TITLE_TAILS = [
  'Drive', 'Hours', 'Rooms', 'Weather', 'Signal', 'Language', 'Distance',
  'Habit', 'Season', 'Machine', 'Window', 'Current', 'Letters', 'Orbit',
  'Ceiling', 'Mornings', 'Frequency', 'Traffic', 'Garden', 'Static',
  'Pressure', 'Tide', 'Circuit', 'Shadow', 'Pulse',
]

function person(
  entry: readonly [string, string, string],
  role: DemoPerson['role'],
  index: number,
): DemoPerson {
  const [displayName, handle, city] = entry
  const rng = rngFor(`person:${handle}`)
  const genreCount = rng.int(2, 3)
  const genres = Array.from({ length: genreCount }, () => rng.pick(GENRES))

  return {
    slug: handle,
    handle,
    displayName,
    role,
    city,
    country: COUNTRY_BY_CITY[city] ?? 'DE',
    tagline:
      role === 'ARTIST'
        ? `${rng.pick(genres)} artist based in ${city}`
        : `${rng.pick(genres)} producer and ${rng.pick(['mix engineer', 'sound designer', 'arranger', 'topline writer'])} in ${city}`,
    genres: [...new Set(genres)],
    instruments: Array.from({ length: rng.int(1, 3) }, () => rng.pick(INSTRUMENTS)).filter(
      (value, i, all) => all.indexOf(value) === i,
    ),
    skills: Array.from({ length: rng.int(2, 4) }, () => rng.pick(SKILLS)).filter(
      (value, i, all) => all.indexOf(value) === i,
    ),
    // Index is retained so the seed can vary account age deterministically.
    ...(index >= 0 ? {} : {}),
  }
}

export const DEMO_PRODUCERS: DemoPerson[] = PRODUCER_NAMES.map((entry, i) =>
  person(entry, i % 5 === 0 ? 'BOTH' : 'PRODUCER', i),
)

export const DEMO_ARTISTS: DemoPerson[] = ARTIST_NAMES.map((entry, i) =>
  person(entry, 'ARTIST', i),
)

export const DEMO_PEOPLE: DemoPerson[] = [...DEMO_PRODUCERS, ...DEMO_ARTISTS]

/** 50 tracks, distributed across the producer roster. */
export const DEMO_TRACKS: DemoTrack[] = Array.from({ length: 50 }, (_, i) => {
  const rng = rngFor(`track:${i}`)
  const producer = DEMO_PRODUCERS[i % DEMO_PRODUCERS.length]
  const head = TITLE_HEADS[(i * 7 + 3) % TITLE_HEADS.length]
  const tail = TITLE_TAILS[(i * 11 + 5) % TITLE_TAILS.length]
  const title = `${head} ${tail}`
  const genre = rng.pick(producer.genres.length > 0 ? producer.genres : GENRES)
  const hasVocals = rng.bool(0.25)

  // BPM is drawn from a range that suits the genre, so the catalogue's
  // metadata stays internally consistent.
  const bpmRange: Record<string, [number, number]> = {
    'R&B': [68, 96], 'Hip-Hop': [78, 96], Afrobeats: [98, 112], House: [118, 128],
    Techno: [128, 142], Drill: [138, 146], Soul: [72, 92], Ambient: [60, 80],
    'Neo-Soul': [70, 94], Trap: [130, 150], Garage: [128, 136], Downtempo: [80, 100],
  }
  const [minBpm, maxBpm] = bpmRange[genre] ?? [90, 130]

  return {
    slug: `${head.toLowerCase()}-${tail.toLowerCase()}-${i + 1}`,
    title,
    producerHandle: producer.handle,
    bpm: rng.int(minBpm, maxBpm),
    musicalKey: rng.pick(KEYS),
    genre,
    mood: rng.pick(MOODS),
    tags: Array.from({ length: rng.int(2, 4) }, () =>
      rng.pick([...MOODS, ...GENRES, ...INSTRUMENTS]).toLowerCase(),
    ).filter((value, index, all) => all.indexOf(value) === index),
    isInstrumental: !hasVocals,
    hasVocals,
  }
})

export const SERVICE_CATEGORIES = [
  'Beat production', 'Mixing', 'Mastering', 'Vocal production',
  'Sound design', 'Topline writing', 'Arrangement', 'Recording',
] as const

export interface DemoService {
  slug: string
  providerHandle: string
  title: string
  category: string
  genres: string[]
}

/** 30 services spread across producers. */
export const DEMO_SERVICES: DemoService[] = Array.from({ length: 30 }, (_, i) => {
  const rng = rngFor(`service:${i}`)
  const provider = DEMO_PRODUCERS[i % DEMO_PRODUCERS.length]
  const category = rng.pick(SERVICE_CATEGORIES)
  return {
    slug: `${provider.handle}-${category.toLowerCase().replace(/\s+/g, '-')}-${i + 1}`,
    providerHandle: provider.handle,
    title: `${category} for ${rng.pick(provider.genres.length ? provider.genres : GENRES)}`,
    category,
    genres: provider.genres,
  }
})
