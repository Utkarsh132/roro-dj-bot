"""Deterministic music theory: Camelot wheel, keys, chords, tempo math."""
import math
import re

CAMELOT_MAJOR = {1: "B", 2: "F#", 3: "Db", 4: "Ab", 5: "Eb", 6: "Bb", 7: "F", 8: "C", 9: "G", 10: "D", 11: "A", 12: "E"}
CAMELOT_MINOR = {1: "G#", 2: "D#", 3: "Bb", 4: "F", 5: "C", 6: "G", 7: "D", 8: "A", 9: "E", 10: "B", 11: "F#", 12: "C#"}
SHARP = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
FLAT = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"]
ENHARMONIC = {"Db": "C#", "Eb": "D#", "Gb": "F#", "Ab": "G#", "Bb": "A#"}
FLAT_KEYS = {("F", "major"), ("Bb", "major"), ("Eb", "major"), ("Ab", "major"), ("Db", "major"),
             ("D", "minor"), ("G", "minor"), ("C", "minor"), ("F", "minor"), ("Bb", "minor"), ("Eb", "minor")}
MAJOR_STEPS = [0, 2, 4, 5, 7, 9, 11]
MINOR_STEPS = [0, 2, 3, 5, 7, 8, 10]
MAJOR_QUAL = ["", "m", "m", "", "", "m", "dim"]
MINOR_QUAL = ["m", "dim", "", "m", "m", "", ""]
MAJOR_NUMERALS = ["I", "ii", "iii", "IV", "V", "vi", "vii\u00b0"]
MINOR_NUMERALS = ["i", "ii\u00b0", "III", "iv", "v", "VI", "VII"]

CHORD_QUALITIES = {
    "": ("major", ((0, 0), (4, 2), (7, 4))),
    "maj": ("major", ((0, 0), (4, 2), (7, 4))),
    "major": ("major", ((0, 0), (4, 2), (7, 4))),
    "m": ("minor", ((0, 0), (3, 2), (7, 4))),
    "min": ("minor", ((0, 0), (3, 2), (7, 4))),
    "minor": ("minor", ((0, 0), (3, 2), (7, 4))),
    "dim": ("diminished", ((0, 0), (3, 2), (6, 4))),
    "diminished": ("diminished", ((0, 0), (3, 2), (6, 4))),
    "°": ("diminished", ((0, 0), (3, 2), (6, 4))),
    "aug": ("augmented", ((0, 0), (4, 2), (8, 4))),
    "augmented": ("augmented", ((0, 0), (4, 2), (8, 4))),
    "+": ("augmented", ((0, 0), (4, 2), (8, 4))),
    "sus2": ("suspended second", ((0, 0), (2, 1), (7, 4))),
    "sus4": ("suspended fourth", ((0, 0), (5, 3), (7, 4))),
    "7": ("dominant seventh", ((0, 0), (4, 2), (7, 4), (10, 6))),
    "dom7": ("dominant seventh", ((0, 0), (4, 2), (7, 4), (10, 6))),
    "maj7": ("major seventh", ((0, 0), (4, 2), (7, 4), (11, 6))),
    "major7": ("major seventh", ((0, 0), (4, 2), (7, 4), (11, 6))),
    "m7": ("minor seventh", ((0, 0), (3, 2), (7, 4), (10, 6))),
    "min7": ("minor seventh", ((0, 0), (3, 2), (7, 4), (10, 6))),
    "minor7": ("minor seventh", ((0, 0), (3, 2), (7, 4), (10, 6))),
    "m7b5": ("half-diminished seventh", ((0, 0), (3, 2), (6, 4), (10, 6))),
    "ø7": ("half-diminished seventh", ((0, 0), (3, 2), (6, 4), (10, 6))),
    "dim7": ("diminished seventh", ((0, 0), (3, 2), (6, 4), (9, 6))),
    "°7": ("diminished seventh", ((0, 0), (3, 2), (6, 4), (9, 6))),
}


LETTERS = "CDEFGAB"
NATURAL_PC = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}


def pitch_class(note: str) -> int:
    """Pitch class 0-11 for any spelling (C, C#, Db, B#, Cb, E##...)."""
    if not note or note[0] not in NATURAL_PC:
        raise ValueError(f"invalid note: {note}")
    accidentals = note[1:]
    if any(c not in "#b" for c in accidentals):
        raise ValueError(f"invalid note: {note}")
    return (NATURAL_PC[note[0]] + accidentals.count("#") - accidentals.count("b")) % 12


def spell(pc: int, root: str, mode: str) -> str:
    """Legacy sharp/flat table spelling (not used for scales any more)."""
    return (FLAT if (root, mode) in FLAT_KEYS else SHARP)[pc % 12]


def spell_degree(root: str, semitones: int, degree: int) -> str:
    """Name the note `degree` letters above `root` that is `semitones` above it, using standard spelling."""
    letter = LETTERS[(LETTERS.index(root[0]) + degree) % 7]
    target = (pitch_class(root) + semitones) % 12
    diff = (target - NATURAL_PC[letter]) % 12
    if diff > 6:
        diff -= 12
    return letter + ("#" * diff if diff > 0 else "b" * -diff)


def camelot_to_key(code: str) -> tuple[str, str]:
    number, letter = int(code[:-1]), code[-1].upper()
    if not 1 <= number <= 12 or letter not in "AB":
        raise ValueError(f"invalid Camelot code: {code}")
    return (CAMELOT_MAJOR[number], "major") if letter == "B" else (CAMELOT_MINOR[number], "minor")


def key_to_camelot(root: str, mode: str) -> str:
    table, letter = (CAMELOT_MAJOR, "B") if mode == "major" else (CAMELOT_MINOR, "A")
    target = pitch_class(root)
    for number, name in table.items():
        if pitch_class(name) == target:
            return f"{number}{letter}"
    raise ValueError(f"unknown key: {root} {mode}")


def compatible_keys(code: str) -> dict[str, str]:
    number, letter = int(code[:-1]), code[-1].upper()
    other = "B" if letter == "A" else "A"
    return {
        "same": code.upper(),
        "relative": f"{number}{other}",
        "up_one": f"{number % 12 + 1}{letter}",
        "down_one": f"{(number - 2) % 12 + 1}{letter}",
    }


def scale_notes(root: str, mode: str) -> list[str]:
    steps = MAJOR_STEPS if mode == "major" else MINOR_STEPS
    return [spell_degree(root, step, i) for i, step in enumerate(steps)]


def diatonic_chords(root: str, mode: str) -> list[tuple[str, str]]:
    notes = scale_notes(root, mode)
    qual = MAJOR_QUAL if mode == "major" else MINOR_QUAL
    nums = MAJOR_NUMERALS if mode == "major" else MINOR_NUMERALS
    return [(nums[i], notes[i] + qual[i]) for i in range(7)]


def chord_root_in_key(chord_root: str, root: str, mode: str) -> bool:
    """Return whether a chord root belongs to a major or natural-minor scale."""
    return pitch_class(chord_root) in {pitch_class(n) for n in scale_notes(root, mode)}


def parse_chord_symbol(symbol: str) -> tuple[str, str, tuple[tuple[int, int], ...]]:
    """Parse a supported chord symbol into root, quality label, and (semitones, scale-degree) tones."""
    match = re.fullmatch(r"\s*([A-Ga-g](?:#|b)?)(.*?)\s*", symbol)
    if not match:
        raise ValueError(f"unsupported chord symbol: {symbol}")
    chord_root = match.group(1)[0].upper() + match.group(1)[1:]
    raw_suffix = re.sub(r"[\s-]+", "", match.group(2))
    # In common chord notation, C M7 means C major seventh while Cm7 means
    # C minor seventh. Preserve that one case distinction before normalizing.
    suffix = "major" if raw_suffix == "M" else "major7" if raw_suffix in {"M7", "Maj7"} else raw_suffix.lower()
    quality = CHORD_QUALITIES.get(suffix)
    if quality is None:
        raise ValueError(f"unsupported chord quality: {suffix or 'unknown'}")
    return chord_root, quality[0], quality[1]


def chord_symbol_notes(symbol: str) -> list[str]:
    chord_root, _quality, tones = parse_chord_symbol(symbol)
    return [spell_degree(chord_root, semitones, degree) for semitones, degree in tones]


def chord_symbol_in_key(symbol: str, root: str, mode: str) -> bool:
    """Return whether every tone in a supported chord symbol belongs to a major/natural-minor scale."""
    _chord_root, _quality, tones = parse_chord_symbol(symbol)
    scale_pitches = {pitch_class(note) for note in scale_notes(root, mode)}
    chord_pitches = {(pitch_class(_chord_root) + semitones) % 12 for semitones, _degree in tones}
    return chord_pitches <= scale_pitches


def chord_in_key(chord_root: str, root: str, mode: str) -> bool:
    """Compatibility alias for the older root-only membership check; prefer chord_symbol_in_key."""
    return chord_root_in_key(chord_root, root, mode)


def semitones_for_tempo_change(from_bpm: float, to_bpm: float) -> float:
    return 12 * math.log2(to_bpm / from_bpm)


def percent_change(from_bpm: float, to_bpm: float) -> float:
    return (to_bpm / from_bpm - 1) * 100
