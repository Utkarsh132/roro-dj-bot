"""Answer supported music-theory questions deterministically.

Requests are selected by their intent and clause, rather than words occurring in
unrelated project notes. Chord checks cover supported full chord symbols against
major/natural-minor scales. They do not model inversions, slash basses, altered
extensions or harmonic/melodic minor. Duration arithmetic currently supports
explicit 4/4 and quarter-note BPM; other beat units need a separate calculation.
"""
import re

from app.services.theory import (
    camelot_to_key,
    chord_root_in_key,
    chord_symbol_in_key,
    chord_symbol_notes,
    compatible_keys,
    diatonic_chords,
    key_to_camelot,
    parse_chord_symbol,
    pitch_class,
    percent_change,
    scale_notes,
    semitones_for_tempo_change,
)

CAMELOT_RE = re.compile(r"(?<![A-Za-z0-9])(1[0-2]|[1-9])([ABab])(?![A-Za-z0-9])")
KEY_RE = re.compile(r"(?<![A-Za-z0-9#])([A-Ga-g](?:#|b)?)\s*((?:natural\s+)?minor|major|maj|min)\b", re.IGNORECASE)
CHORD_RE = re.compile(
    r"(?<![A-Za-z0-9#])([A-Ga-g](?:#|b)?"
    r"(?:\s*(?:major|minor|maj|min|m|M|diminished|dim|augmented|aug|sus2|sus4|"
    r"major7|maj7|M7|minor7|min7|m7b5|m7|dom7|dim7|7|ø7|°7|°|\+))?)"
    r"\s+(?:chord|triad)\b",
    re.IGNORECASE,
)
QUALIFIED_CHORD_RE = re.compile(
    r"(?<![A-Za-z0-9#])([A-Ga-g](?:#|b)?\s*(?:major|minor|maj|min|m|diminished|dim|"
    r"augmented|aug|sus2|sus4|major7|maj7|M7|minor7|min7|m7b5|m7|dom7|dim7|7|ø7|°7|°|\+))"
    r"(?=\s|[?.!,;:]|$)",
    re.IGNORECASE,
)
KEY_CONTEXT_RE = re.compile(r"(?:\bin|\bkey(?:\s+(?:of|is))?|\b(?:song|track)\s+is\s+in)\s*$", re.IGNORECASE)
KEY_SUFFIX_CONTEXT_RE = re.compile(r"^\s*(?:key|song|track)\b", re.IGNORECASE)
TEMPO_RE = re.compile(r"(\d{2,3}(?:\.\d+)?)\s*(?:bpm)?\s*(?:to|into|->|\u2192)\s*(\d{2,3}(?:\.\d+)?)", re.IGNORECASE)
MEMBERSHIP_RE = re.compile(
    r"\b(?:does|do|would|will|is|are|can|could)\b.{0,150}"
    r"\b(?:fit|work|belong|diatonic|play|use|in)\b", re.IGNORECASE,
)
NOTE_REQUEST_RE = re.compile(
    r"\b(?:what|which|list|give|show|name)\b.{0,55}\b(?:notes?|scale)\b"
    r"|^\s*(?:notes?\s+(?:of|in)|[A-Ga-g](?:#|b)?\s+(?:major|minor)\s+scale)\b",
    re.IGNORECASE,
)
CHORD_LIST_REQUEST_RE = re.compile(
    r"\b(?:what|which|list|give|show|name)\b.{0,55}\b(?:diatonic\s+)?chords\b",
    re.IGNORECASE,
)
INTERVAL_RE = re.compile(
    r"\b(perfect|major|minor|augmented|diminished)\s+"
    r"(unison|second|third|fourth|fifth|sixth|seventh|octave)\b", re.IGNORECASE,
)
INTERVAL_BASE = {'unison': 0, 'second': 2, 'third': 4, 'fourth': 5,
                 'fifth': 7, 'sixth': 9, 'seventh': 11, 'octave': 12}
PERFECT_INTERVALS = {'unison', 'fourth', 'fifth', 'octave'}


def _name(code: str) -> str:
    root, mode = camelot_to_key(code)
    return f"{code} ({root} {mode})"


def _norm_root(raw: str) -> str:
    return raw[0].upper() + raw[1:].replace("B", "b") if len(raw) > 1 else raw.upper()


def _norm_mode(raw: str) -> str:
    return "major" if raw.lower().startswith("maj") else "minor"


def _clauses(message: str) -> list[str]:
    # Keep musical qualifications in the clause and permit explicit key context
    # on another line. Do not truncate the user's request to its first line.
    return [part.strip() for part in re.split(r"\n+|(?<=[?!;])\s+|(?<=\.)\s+(?=[A-Za-z])", message)
            if part.strip()]


def _contextual_keys(message: str):
    return [m for m in KEY_RE.finditer(message)
            if KEY_CONTEXT_RE.search(message[:m.start()])
            or KEY_SUFFIX_CONTEXT_RE.search(message[m.end():])]


def _key_match(message: str):
    matches = list(KEY_RE.finditer(message))
    if not matches:
        return None
    contextual = _contextual_keys(message)
    return contextual[-1] if contextual else matches[-1]


def _membership_key(clause: str, message: str):
    local = _contextual_keys(clause)
    if local:
        return local[-1], clause
    context = _contextual_keys(message)
    if context:
        return context[-1], message
    local = list(KEY_RE.finditer(clause))
    # Without a key introducer, two named qualities still distinguish the
    # candidate chord and target scale (e.g. "Does D major fit A minor?").
    return (local[-1], clause) if len(local) >= 2 else (None, clause)


def _chord_reply(symbol: str, root: str, mode: str) -> str:
    notes_in_key = scale_notes(root, mode)
    scale_pitches = {pitch_class(n) for n in notes_in_key}
    chord_root, quality, _tones = parse_chord_symbol(symbol)
    tones = chord_symbol_notes(symbol)
    out_of_key = [note for note in tones if pitch_class(note) not in scale_pitches]
    rendered = " ".join(tones)
    root_fits = chord_root_in_key(chord_root, root, mode)
    if not out_of_key:
        return (f"Yes. {chord_root} {quality} ({rendered}) is fully diatonic to "
                f"{root} {mode}; its root is in the scale too.")
    if root_fits:
        return (f"No. {chord_root} {quality} ({rendered}) is not fully diatonic to {root} {mode}: "
                f"the root {chord_root} is in the scale, but {', '.join(out_of_key)} "
                f"{'is' if len(out_of_key) == 1 else 'are'} not.")
    return (f"No. {chord_root} {quality} ({rendered}) is not fully diatonic to {root} {mode}; "
            f"its root {chord_root} is outside the scale.")


def _camelot_reply(code: str) -> str:
    code = code.upper()
    c = compatible_keys(code)
    return (
        f"Common harmonic mixing candidates for {_name(code)}:\n"
        f"- {_name(c['relative'])}: relative major/minor, same scale notes\n"
        f"- {_name(c['up_one'])}: adjacent key, one step clockwise\n"
        f"- {_name(c['down_one'])}: adjacent key, one step counter-clockwise\n"
        f"The same key ({code}) is another candidate. Check the actual melodies and blend by ear; "
        f"Camelot numbers alone do not establish energy or guarantee a clean mix."
    )


def _tempo_reply(a: float, b: float) -> str:
    pct, semis = percent_change(a, b), semitones_for_tempo_change(a, b)
    direction = "up" if b > a else "down"
    tip = "Try a long blend if the phrasing and sounds suit it." if abs(pct) <= 6 else "Consider a short blend, breakdown, or filter transition."
    return (f"That is a {abs(pct):.1f}% tempo change {direction}, about {abs(semis):.2f} semitones "
            f"if the pitch follows the speed. {tip}")


def _arithmetic_reply(clause: str) -> str | None:
    lower = clause.lower()
    if re.search(r"\b(?:how\s+many|number\s+of|count\s+of)\s+(?:semitones?|half[- ]steps?)\b"
                 r"|^\s*(?:semitones?|half[- ]steps?)\s+(?:in|of|for)\b", lower):
        intervals = list(INTERVAL_RE.finditer(clause))
        if len(intervals) == 1:
            quality, degree = [part.lower() for part in intervals[0].groups()]
            perfect = degree in PERFECT_INTERVALS
            if quality in ('major', 'minor') and perfect or quality == 'perfect' and not perfect:
                return None
            offset = {'perfect': 0, 'major': 0, 'minor': -1, 'augmented': 1,
                      'diminished': -1 if perfect else -2}[quality]
            semitones = INTERVAL_BASE[degree] + offset
            if semitones >= 0:
                return f"A {quality} {degree} spans {semitones} semitones in twelve-tone equal temperament."
    if not re.search(r"\b(?:how\s+long|duration|how\s+much\s+time|how\s+many\s+seconds)\b", lower):
        return None
    bars = re.search(r"\b(\d+)\s+bars?\b", lower)
    bpm = re.search(r"\b(\d+(?:\.\d+)?)\s*bpm\b", lower)
    if (bars and bpm and re.search(r"\b4\s*/\s*4\b", lower)
            and not re.search(r"\b(?:dotted|eighth|half[- ]note|beat\s+unit)\b", lower)):
        count, tempo = int(bars.group(1)), float(bpm.group(1))
        if count > 0 and tempo > 0:
            seconds = count * 4 * 60 / tempo
            return (f"At {tempo:g} quarter-note BPM, {count} bars of 4/4 contain {count * 4} beats "
                    f"and last {seconds:g} seconds ({count} × 4 × 60 / {tempo:g}).")
    return None


def try_theory(message: str) -> str | None:
    try:
        return _route(message)
    except (ValueError, KeyError, ZeroDivisionError):
        return None


def _route(message: str) -> str | None:
    lower = message.lower()
    # A BPM range inside a creative brief is not tempo arithmetic. Chord
    # progressions also need musical goals, rather than just a chord catalogue.
    if (re.search(r"\b(?:plan|build|design|create|arrange|compose|write)\b.{0,100}"
                  r"\b(?:set|arrangement|song|beat|chorus|verse)\b", lower)
            or re.search(r"\bchord\s+progression\b", lower)):
        return None

    for clause in _clauses(message):
        text = clause.lower()
        # An explicit compound request needs a model answer to cover its
        # creative/explanatory part as well as its scalar theory facts.
        if re.search(r"\band\s+(?:how|why|what|which|can|could|should)\b", text):
            return None
        arithmetic = _arithmetic_reply(clause)
        if arithmetic:
            return arithmetic
        key = _key_match(clause)
        relative_request = re.search(r"\brelative\s+(major|minor)\b", text)
        if relative_request:
            if key is None:
                explicit_context = _contextual_keys(message)
                key = explicit_context[-1] if explicit_context else None
        if key and relative_request:
            requested = relative_request.group(1)
            root, mode = _norm_root(key.group(1)), _norm_mode(key.group(2))
            if requested != mode:
                relative = scale_notes(root, mode)[2 if mode == 'minor' else 5]
                return f"The relative {requested} of {root} {mode} is {relative} {requested}; they share the same scale notes."

        if 'bpm' in text and re.search(r"\b(?:change|percentage|percent|pitch|semitones?|moving|go|going|how\s+big)\b", text):
            t = TEMPO_RE.search(clause)
            if t:
                a, b = float(t.group(1)), float(t.group(2))
                if a > 0 and b > 0 and a != b:
                    return _tempo_reply(a, b)

        codes = [match.group(0).upper() for match in CAMELOT_RE.finditer(clause)]
        if codes and re.search(r"\b(?:keys?|mix|camelot|harmonic|next|compatible|safe|wheel)\b|what\s+(?:is|'s)", text):
            if len(codes) == 2 and re.search(r"\b(?:mix|compatible|safe|fit|work)\b", text):
                first, second = codes
                fits = second in compatible_keys(first).values()
                qualifier = 'a standard neighboring/relative/same-key candidate' if fits else 'outside the standard neighboring/relative/same-key choices'
                return (f"{_name(second)} is {qualifier} for {_name(first)}. "
                        f"This describes harmonic compatibility; listen to the actual notes and blend before deciding.")
            if len(codes) == 1:
                if re.search(r"\b(?:mix|next|compatible|safe)\b", text):
                    return _camelot_reply(codes[0])
                return f"{_name(codes[0])} on the Camelot wheel."
        if key and 'camelot' in text:
            root, mode = _norm_root(key.group(1)), _norm_mode(key.group(2))
            return f"{root} {mode} is {key_to_camelot(root, mode)} on the Camelot wheel."

        if key and NOTE_REQUEST_RE.search(clause):
            root, mode = _norm_root(key.group(1)), _norm_mode(key.group(2))
            return f"{root} {mode}: {' '.join(scale_notes(root, mode))}."
        if key and CHORD_LIST_REQUEST_RE.search(clause):
            root, mode = _norm_root(key.group(1)), _norm_mode(key.group(2))
            chords = ', '.join(f'{n} {ch}' for n, ch in diatonic_chords(root, mode))
            return f"{root} {mode}: {chords}."

        if not MEMBERSHIP_RE.search(clause):
            continue
        if re.search(r"[A-Ga-g](?:#|b)?\s*/\s*[A-Ga-g](?:#|b)?\b", clause):
            return None
        if re.search(r"\b(?:borrowed|borrowing|borrow|modal\s+interchange)\b", text):
            return None
        target, target_message = _membership_key(clause, message)
        if target is None:
            continue
        root, mode = _norm_root(target.group(1)), _norm_mode(target.group(2))
        # Remove only the target key from this request clause. If key context
        # was on another line, preserve this clause's complete candidate chord.
        rest = (clause[:target.start()] + ' ' + clause[target.end():]
                if target_message == clause else clause)
        chord = CHORD_RE.search(rest)
        qualified = QUALIFIED_CHORD_RE.search(rest)
        symbol = chord.group(1).strip() if chord else qualified.group(1).strip() if qualified else None
        if symbol is None:
            continue
        # A lowercase pronoun is not an A-minor symbol. Explicit "am chord"
        # remains supported, as does the musical shorthand in "Does am fit?".
        if not chord and symbol.lower() == 'am' and re.search(r'\bI\s*$', rest[:qualified.start()], re.IGNORECASE):
            continue
        if re.fullmatch(r"[A-Ga-g](?:#|b)?", symbol):
            c = _norm_root(symbol)
            in_scale = chord_root_in_key(c, root, mode)
            note_list = ' '.join(scale_notes(root, mode))
            root_message = f"The root {c} is {'in' if in_scale else 'outside'} {root} {mode} ({note_list}), "
            if in_scale:
                major_notes, minor_notes = chord_symbol_notes(f'{c} major'), chord_symbol_notes(f'{c} minor')
                major_ok, minor_ok = chord_symbol_in_key(f'{c} major', root, mode), chord_symbol_in_key(f'{c} minor', root, mode)
                examples = (f"{c} major ({' '.join(major_notes)}) is {'in' if major_ok else 'not in'} the key; "
                            f"{c} minor ({' '.join(minor_notes)}) is {'in' if minor_ok else 'not in'} the key.")
                return (root_message + f"but '{symbol} chord' does not specify a quality, so I cannot confirm "
                        f'all its notes. {examples}')
            return root_message + 'so the complete chord cannot be diatonic.'
        return _chord_reply(symbol, root, mode)
    return None
