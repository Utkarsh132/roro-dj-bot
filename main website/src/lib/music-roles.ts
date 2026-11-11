/**
 * What people actually do in a record.
 *
 * "Producer" is used on most music platforms as a single label covering a dozen
 * different jobs, which makes it useless for finding anyone: an artist looking
 * for someone to comp vocals and an artist looking for someone to master a
 * record are both shown the same list of "producers". These are the real roles,
 * so a search can mean something.
 *
 * The keys are stored in the database and must never be renamed once used —
 * profiles and posts reference them. Labels and descriptions can change freely.
 *
 * Grouped as the industry groups them, because that is how people look: someone
 * who needs a mix knows they need an engineer before they know which one.
 */

export type MusicRoleGroup = 'creative' | 'engineering' | 'media'

export interface MusicRole {
  key: string
  label: string
  /** One line, in plain terms — this is what someone hiring reads. */
  blurb: string
  group: MusicRoleGroup
}

export const MUSIC_ROLE_GROUPS: { key: MusicRoleGroup; label: string; blurb: string }[] = [
  {
    key: 'creative',
    label: 'Making the record',
    blurb: 'The people who decide what the song is.',
  },
  {
    key: 'engineering',
    label: 'Capturing and finishing it',
    blurb: 'The people who make it sound like a record.',
  },
  {
    key: 'media',
    label: 'Sound for picture and stage',
    blurb: 'Work where the audio serves something else.',
  },
]

export const MUSIC_ROLES: MusicRole[] = [
  // --- Making the record ---
  {
    key: 'music_producer',
    label: 'Music producer',
    blurb: 'Guides the creative vision, the arrangement and the recording of a song or album.',
    group: 'creative',
  },
  {
    key: 'vocal_producer',
    label: 'Vocal producer',
    blurb: 'Coaches singers through a session and comps the best takes into one performance.',
    group: 'creative',
  },
  {
    key: 'beatmaker',
    label: 'Beatmaker',
    blurb: 'Builds the instrumental — the rhythm, the loops, the bed the song sits on.',
    group: 'creative',
  },
  {
    key: 'songwriter',
    label: 'Songwriter / composer',
    blurb: 'Writes the melodies, the chords and the lyrics.',
    group: 'creative',
  },

  // --- Capturing and finishing it ---
  {
    key: 'recording_engineer',
    label: 'Recording / tracking engineer',
    blurb: 'Runs the microphones and the room so the take is captured cleanly.',
    group: 'engineering',
  },
  {
    key: 'mixing_engineer',
    label: 'Mixing engineer',
    blurb: 'Balances and blends the separate tracks until they sound like one thing.',
    group: 'engineering',
  },
  {
    key: 'mastering_engineer',
    label: 'Mastering engineer',
    blurb: 'Final EQ and compression — makes the record ready to release.',
    group: 'engineering',
  },
  {
    key: 'live_sound_engineer',
    label: 'Live sound engineer',
    blurb: 'Mixes a concert or an event in the room, in real time.',
    group: 'engineering',
  },

  // --- Sound for picture and stage ---
  {
    key: 'sound_designer',
    label: 'Sound designer',
    blurb: 'Builds effects and soundscapes for film, television and games.',
    group: 'media',
  },
  {
    key: 'foley_artist',
    label: 'Foley artist',
    blurb: 'Performs everyday sounds — footsteps, cloth, handling — in sync with picture.',
    group: 'media',
  },
  {
    key: 're_recording_mixer',
    label: 'Re-recording mixer',
    blurb: 'Combines dialogue, music and effects into the final soundtrack.',
    group: 'media',
  },
  {
    key: 'music_supervisor',
    label: 'Music supervisor',
    blurb: 'Chooses and clears music for film, television and advertising.',
    group: 'media',
  },
]

const BY_KEY = new Map(MUSIC_ROLES.map((role) => [role.key, role]))

export function musicRole(key: string): MusicRole | undefined {
  return BY_KEY.get(key)
}

/** Label for a stored key. Falls back to the key so an old value still renders
 *  as something rather than disappearing from a profile. */
export function musicRoleLabel(key: string): string {
  return BY_KEY.get(key)?.label ?? key
}

export function musicRolesIn(group: MusicRoleGroup): MusicRole[] {
  return MUSIC_ROLES.filter((role) => role.group === group)
}

/** Drops anything not in the taxonomy and removes duplicates. Applied on write,
 *  so a client cannot store arbitrary strings in a field that is rendered and
 *  searched. */
export function sanitiseRoleKeys(keys: readonly string[] | null | undefined): string[] {
  if (!keys) return []
  return [...new Set(keys.filter((key) => BY_KEY.has(key)))]
}

export const MUSIC_ROLE_KEYS = MUSIC_ROLES.map((role) => role.key)
