/**
 * The enrolment question set.
 *
 * Kept as data rather than JSX so the wizard, the review step and the admin
 * view all read from one list. A question added here appears in all three
 * without any of them being edited, which is what stops the admin page slowly
 * falling behind the form — the failure the notification links already had once.
 *
 * `key` is stored verbatim in EnrolmentAnswer.key and must never be renamed
 * once answers exist against it; the label can change freely.
 */

export type Audience = 'producer' | 'artist'

export interface EnrolmentQuestion {
  key: string
  label: string
  hint?: string
  audience: Audience
  kind: 'text' | 'textarea' | 'select'
  options?: string[]
  placeholder?: string
}

export const ENROLMENT_QUESTIONS: EnrolmentQuestion[] = [
  // --- Producers and sellers ---
  {
    key: 'producer.daw',
    label: 'What do you produce in?',
    audience: 'producer',
    kind: 'select',
    options: ['Ableton Live', 'FL Studio', 'Logic Pro', 'Cubase', 'Pro Tools', 'Reaper', 'Bitwig', 'Studio One', 'Other'],
  },
  {
    key: 'producer.setup',
    label: 'Your setup',
    hint: 'Room, monitors, outboard, signature instruments. Buyers read this.',
    audience: 'producer',
    kind: 'textarea',
    placeholder: 'Treated room in Neukölln, Genelec 8040s, Juno-106, a lot of tape…',
  },
  {
    key: 'producer.samples',
    label: 'How do you handle samples?',
    hint: 'Stated up front because it decides what a buyer can legally release.',
    audience: 'producer',
    kind: 'select',
    options: [
      'Everything is original — no third-party samples',
      'Royalty-free packs only, licences retained',
      'I clear samples before release',
      'I use samples and flag them per track',
    ],
  },
  {
    key: 'producer.turnaround',
    label: 'Typical turnaround',
    audience: 'producer',
    kind: 'select',
    options: ['Under 48 hours', '2–5 days', 'About a week', '2 weeks or more', 'Depends on the project'],
  },
  {
    key: 'producer.rates',
    label: 'Usual rate range',
    hint: 'A range, not a quote. It stops mismatched enquiries before they start.',
    audience: 'producer',
    kind: 'text',
    placeholder: 'e.g. €150–600 per track',
  },

  // --- Artists and buyers ---
  {
    key: 'artist.working_on',
    label: 'What are you working on?',
    audience: 'artist',
    kind: 'textarea',
    placeholder: 'An EP, four tracks, somewhere between UKG and neo-soul…',
  },
  {
    key: 'artist.budget',
    label: 'Budget range',
    hint: 'Optional, and only shown to people you actually contact.',
    audience: 'artist',
    kind: 'select',
    options: ['Under €100', '€100–500', '€500–2,000', '€2,000+', 'Still working it out'],
  },
  {
    key: 'artist.release',
    label: 'Release plans',
    audience: 'artist',
    kind: 'select',
    options: ['Self-releasing', 'Independent label', 'Signed', 'Not releasing yet — building a catalogue'],
  },
  {
    key: 'artist.needs',
    label: 'What do you need help with?',
    audience: 'artist',
    kind: 'textarea',
    placeholder: 'Mixing, mastering, topline writing, someone who can actually play bass…',
  },
]

/** Which questions apply to a role. BOTH genuinely gets both sets. */
export function questionsFor(role: 'ARTIST' | 'PRODUCER' | 'BOTH'): EnrolmentQuestion[] {
  if (role === 'BOTH') return ENROLMENT_QUESTIONS
  const audience: Audience = role === 'PRODUCER' ? 'producer' : 'artist'
  return ENROLMENT_QUESTIONS.filter((question) => question.audience === audience)
}

/** Look up a label for display — used by the admin view, which stores only keys. */
export function labelForKey(key: string): string {
  return ENROLMENT_QUESTIONS.find((question) => question.key === key)?.label ?? key
}

/** Suggested values, offered as chips so nobody types a genre from scratch. */
export const GENRE_SUGGESTIONS = [
  'Techno', 'House', 'Deep House', 'Minimal', 'Drum & Bass', 'UK Garage', 'Dubstep',
  'Hip-Hop', 'Trap', 'Boom Bap', 'R&B', 'Neo-Soul', 'Jazz', 'Ambient', 'Experimental',
  'Afrobeats', 'Amapiano', 'Reggaeton', 'Pop', 'Indie', 'Rock', 'Disco', 'Funk',
]

export const INSTRUMENT_SUGGESTIONS = [
  'Vocals', 'Guitar', 'Bass', 'Drums', 'Piano', 'Keys', 'Synthesiser', 'Modular',
  'Saxophone', 'Trumpet', 'Strings', 'Percussion', 'Turntables', 'MPC',
]

export const SKILL_SUGGESTIONS = [
  'Production', 'Mixing', 'Mastering', 'Songwriting', 'Topline', 'Arrangement',
  'Sound design', 'Vocal production', 'Recording', 'Editing', 'DJing', 'A&R',
]

export const LANGUAGE_SUGGESTIONS = [
  'English', 'German', 'Turkish', 'Polish', 'Russian', 'Spanish', 'French',
  'Italian', 'Portuguese', 'Arabic', 'Dutch', 'Ukrainian',
]
