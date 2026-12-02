"""Bounded application facts for an explanation, not a second chat orchestrator.

Chord and scale spelling delegate to the existing theory functions. Duration
arithmetic uses Fraction from parsed strings; meters describe note values,
never implicitly dotted tempo beats. Explanations are checked for explicit
claims about these facts. Creative usefulness and arbitrary prose remain
semantic review concerns rather than certified regex results.
"""
from __future__ import annotations

from collections.abc import Iterable
from fractions import Fraction
import json
import re
import unicodedata

from app.theory_evidence_models import TheoryResult
from app.services.response_contract import Violation, instruction_text, scoped_request
from app.services.theory import (
    chord_root_in_key, chord_symbol_in_key, chord_symbol_notes,
    parse_chord_symbol, pitch_class, scale_notes,
)

MAX_RESULTS = 6
MAX_REQUEST = 8000
NUMBER = r"(?:[+-]?\d+(?:\.\d+)?(?:\s*/\s*\d+)?)"
ROOT = r"[A-G](?:#|b)?"
QUALITY = r"(?:natural\s+minor|major\s+seventh|minor\s+seventh|dominant\s+seventh|half[- ]diminished\s+seventh|diminished\s+seventh|suspended\s+(?:second|fourth)|major7|minor7|maj7|min7|m7b5|dom7|dim7|M7|m7|ø7|°7|major|minor|maj|min|diminished|dim|augmented|aug|sus2|sus4|m|M|7|°|\+)"
SYMBOL = rf"{ROOT}(?:(?:add|maj|min|sus|dim|aug|dom|m)\d+[^\s,;?.]*|\s*{QUALITY}|\d+(?:[^\s,;?.]*))?(?:/[A-G](?:#|b)?)?"
KEY = re.compile(rf"(?<![\w#])({ROOT})\s+((?:natural\s+)?minor|major)\b", re.I)
QUALIFIED = re.compile(rf"(?<![\w#])({ROOT}\s*{QUALITY})(?![\w#])", re.I)
BAR = re.compile(rf"(?<![\w.])({NUMBER})\s*bars?\b", re.I)
TEMPO = re.compile(rf"(?<![\w.])({NUMBER})\s*(?:(?:dotted[- ]?)?(?:quarter|half|eighth|sixteenth)[- ](?:note[- ]?)?)?\s*(?:bpm|beats?\s+per\s+minute)\b", re.I)
METER = re.compile(r"(?<![\w\d/.])([+-]?\d+)\s*/\s*([+-]?\d+)(?![\d/]|\.\d)")
# Narrative verbs such as "last"/"take" also describe arrangements and edits
# ("the last bar", "make the pad last eight bars"). Only an explicit timing
# request opens a calculation; attributable missing-input follow-ups below
# retain their existing narrow route without reinterpreting creative history.
DURATION_INTENT = re.compile(r"\b(?:calculate|compute|duration|how\s+(?:long|much\s+time)|how\s+many\s+(?:seconds|minutes|beats)|length|timing|time\s+(?:for|of))\b", re.I)
CHORD_INTENT = re.compile(r"\b(?:spell|notes?|tones?|chord|triad|fit|belong|diatonic|membership|in\s+key)\b", re.I)
MEMBERSHIP = re.compile(r"\b(?:fit|belong|diatonic|membership|in\s+(?:the\s+)?key|check|against|within)\b", re.I)
SCALE_SCOPE = "Major and natural-minor scales in twelve-tone equal temperament."
CHORD_SCOPE = "Existing supported root-position chord qualities; no slash chords, inversions or altered/extended additions."
DURATION_SCOPE = "Explicit meter and note-value BPM; quarter, half, eighth, sixteenth and dotted-quarter/eighth/half tempo units."
UNIT_Q = {"quarter": Fraction(1), "half": Fraction(2), "eighth": Fraction(1, 2), "sixteenth": Fraction(1, 4),
          "dotted-quarter": Fraction(3, 2), "dotted-eighth": Fraction(3, 4), "dotted-half": Fraction(3)}
ALIASES = {"major seventh": "maj7", "minor seventh": "m7", "dominant seventh": "7", "diminished seventh": "dim7",
           "half-diminished seventh": "m7b5", "half diminished seventh": "m7b5", "suspended second": "sus2", "suspended fourth": "sus4"}


def _fraction(raw: str) -> Fraction:
    if len(raw) > 24:
        raise ValueError("numeric input too long")
    value = Fraction(re.sub(r"\s+", "", raw))
    if abs(value.numerator) > 10**12 or value.denominator > 10**6:
        raise ValueError("numeric precision outside scope")
    return value


def rational(value: Fraction) -> dict[str, int]:
    return {"numerator": value.numerator, "denominator": value.denominator}


def _from_json(value) -> Fraction:
    if isinstance(value, dict):
        return Fraction(value["numerator"], value["denominator"])
    return Fraction(str(value))


def _number_display(value: Fraction) -> str:
    return str(value.numerator) if value.denominator == 1 else f"{value.numerator}/{value.denominator}"


def _seconds_display(value: Fraction) -> str:
    if value.denominator == 1:
        return f"{value.numerator} seconds"
    return f"{_number_display(value)} seconds (approximately {float(value):.3f} seconds)"


def _normalize(text: str) -> str:
    text = unicodedata.normalize("NFC", text).replace("♯", "#").replace("♭", "b").replace("♮", "")
    text = re.sub(r"\b([A-Ga-g])[- ]flat\b", lambda m: m.group(1).upper() + "b", text, flags=re.I)
    return re.sub(r"\b([A-Ga-g])[- ]sharp\b", lambda m: m.group(1).upper() + "#", text, flags=re.I)


def _live_text(message: str) -> str:
    """Masks directives in quotations but permits a narrowly quoted chord operand."""
    active = scoped_request(message[:MAX_REQUEST])
    # Quoted operands must be wholly a musical symbol, and governed by a live
    # spelling/notes directive. Quoted numerical reference values never resume.
    operand = re.compile(r"(?P<prefix>\b(?:spell(?:\s+(?:the|an?))?(?:\s+chord)?|(?:list|show|name|give)\s+(?:me\s+)?(?:the\s+)?(?:notes|tones)(?:\s+(?:of|in|for))?(?:\s+(?:the|an?))?|does|would|will|can|check|fit|fits|against|within|in|key\s+of)\s+)[\"“‘'](?P<symbol>[^\"”’'\n]{1,45})[\"”’']", re.I)
    def unwrap(match):
        symbol = _normalize(match.group("symbol"))
        return match.group("prefix") + symbol if re.fullmatch(SYMBOL, symbol, re.I) else match.group()
    return _normalize(instruction_text(operand.sub(unwrap, active)))


def _symbol(raw: str) -> str:
    raw = re.sub(r"\s+", " ", raw.strip())
    for phrase, replacement in ALIASES.items():
        raw = re.sub(re.escape(phrase), replacement, raw, flags=re.I)
    return raw[0].upper() + raw[1:] if raw else raw


def _result(operation, inputs, status, display, *, output=None, units=None, assumptions=None, clarification=None, scope=None):
    return TheoryResult(id="pending", operation=operation, inputs=inputs, output=output or {}, units=units or {},
                        assumptions=assumptions or [], supported_scope=scope or CHORD_SCOPE,
                        status=status, display=display, clarification=clarification)


def chord_result(symbol: str, key_root: str | None = None, mode: str | None = None) -> TheoryResult:
    inputs = {"symbol": symbol}
    operation = "chord_membership" if key_root else "chord_tones"
    if key_root:
        inputs.update(key_root=key_root, scale_form="natural minor" if mode == "minor" else "major")
    try:
        root, quality, _tones = parse_chord_symbol(_symbol(symbol))
        # Root alone in ordinary prose does not establish which chord quality.
        if re.fullmatch(ROOT, symbol, re.I):
            return _result(operation, inputs, "clarification_needed", f"{symbol} does not specify a chord quality.",
                           clarification=f"Which chord quality do you mean for {symbol}?")
        notes = chord_symbol_notes(_symbol(symbol))
    except ValueError:
        return _result(operation, inputs, "unsupported", f"{symbol} is outside the supported chord-symbol scope; its tones are not verified.")
    inputs.update(root=root, quality=quality)
    output = {"notes": notes}
    assumptions = ["Chord notes are theoretical spellings, not an inversion or voicing recommendation."]
    if key_root:
        scale = scale_notes(key_root, mode)
        pitches = {pitch_class(note) for note in scale}
        members = [{"note": note, "in_scale": pitch_class(note) in pitches} for note in notes]
        output.update(scale_notes=scale, per_note_membership=members,
                      root_in_scale=chord_root_in_key(root, key_root, mode),
                      whole_chord_in_scale=chord_symbol_in_key(_symbol(symbol), key_root, mode))
        label = f"{key_root} {'natural minor' if mode == 'minor' else 'major'}"
        outside = [item["note"] for item in members if not item["in_scale"]]
        display = f"{root} {quality}: {', '.join(notes)}. "
        display += (f"Every tone fits {label}." if not outside else
                    f"The whole chord does not fit {label}; {', '.join(outside)} {'is' if len(outside) == 1 else 'are'} outside the scale.")
        if not outside or output["root_in_scale"]:
            display += f" The root {root} is in the scale."
        else:
            display += f" The root {root} is outside the scale."
        assumptions.append("Membership compares every chord tone by pitch class; minor means natural minor.")
    else:
        display = f"{root} {quality}: {', '.join(notes)}."
    return _result(operation, inputs, "success", display, output=output, assumptions=assumptions)


def _scale_result(root: str, mode: str, text: str) -> TheoryResult:
    inputs = {"root": root, "scale_form": "natural minor" if mode == "minor" else "major"}
    if re.search(r"\b(?:harmonic|melodic)\s+minor\b", text, re.I):
        return _result("scale_notes", inputs, "unsupported", "Harmonic/melodic minor is outside this calculator's verified scope.", scope=SCALE_SCOPE)
    notes = scale_notes(root, mode)
    return _result("scale_notes", inputs, "success", f"{root} {inputs['scale_form']} scale: {', '.join(notes)}.",
                   output={"notes": notes}, assumptions=["Minor means natural minor, not harmonic or melodic minor."], scope=SCALE_SCOPE)


def _extract_chords(text: str) -> list[TheoryResult]:
    # Software release notes are not requests for chord notes. Mask the phrase
    # before testing theory intent, while preserving other explicit theory tasks.
    text = re.sub(r"\brelease\s+notes?\b", " " , text, flags=re.I)
    if not CHORD_INTENT.search(text):
        return []
    results = []
    # A membership key is explicitly introduced, or the final named scale in a
    # chord-fit question. It is not inferred from unrelated quoted/history data.
    key_matches = list(KEY.finditer(text))
    member = bool(MEMBERSHIP.search(text))
    target = None
    if member:
        explicit = [m for m in key_matches if re.search(r"\b(?:in|against|within|fit|fits|belong\s+to|key\s+(?:of|is))\s*$", text[:m.start()], re.I)
                    or re.match(r"\s+(?:key|scale)\b", text[m.end():], re.I)]
        target = explicit[-1] if explicit else key_matches[-1] if len(key_matches) >= 2 else None
    scale_matches = [m for m in key_matches if re.match(r"\s+scale\b", text[m.end():], re.I)]
    for match in scale_matches:
        if target and match.span() == target.span():
            continue
        root = match.group(1)[0].upper() + match.group(1)[1:]
        mode = "minor" if "minor" in match.group(2).lower() else "major"
        results.append(_scale_result(root, mode, text))
    # Preserve unknown suffixes/slash forms so they produce an unsupported
    # result rather than a silently shortened valid chord.
    candidates = []
    explicit = re.compile(rf"(?<![\w#])({SYMBOL})\s+(?:chord|triad)\b", re.I)
    for match in explicit.finditer(text):
        candidates.append((match.start(1), match.end(1), match.group(1)))
    for match in QUALIFIED.finditer(text):
        if re.match(r"\d|/", text[match.end():]):
            continue
        if any(start <= match.start() < end for start, end, _ in candidates):
            continue
        candidates.append((match.start(1), match.end(1), match.group(1)))
    # Compact symbols at a live spelling/notes/fit directive, including C9.
    directive = re.compile(rf"\b(?:spell|notes?\s+(?:of|in|for)|tones?\s+(?:of|in|for)|does|check)\s+(?:(?:the|an?)\s+)?({SYMBOL})(?=\s|[.,?!;:]|$)", re.I)
    for match in directive.finditer(text):
        if not any(start <= match.start(1) < end for start, end, _ in candidates):
            candidates.append((match.start(1), match.end(1), match.group(1)))
    for start, end, raw in sorted(candidates):
        if target and target.start() <= start < target.end():
            continue
        if any(m.start() <= start < m.end() for m in scale_matches):
            continue
        # Skip A-minor-like ordinary pronouns; a musical suffix/root must occur
        # in an explicit request or immediately before chord/triad.
        if raw.lower() == "am" and re.search(r"\bI\s*$", text[:start], re.I):
            continue
        symbol = _symbol(raw)
        if re.search(r"\b(?:inversions?|inverted|slash[- ]chord|altered)\b", text, re.I):
            results.append(_result("chord_tones", {"symbol": symbol}, "unsupported", f"{symbol}: inversions, slash basses and altered extensions are outside the verified scope."))
            continue
        if any(r.inputs.get("symbol") == symbol for r in results):
            continue
        if target:
            key_root = target.group(1)[0].upper() + target.group(1)[1:]
            mode = "minor" if "minor" in target.group(2).lower() else "major"
            if re.search(r"\b(?:harmonic|melodic)\s+minor\b", text, re.I):
                results.append(_result("chord_membership", {"symbol": symbol, "key_root": key_root}, "unsupported",
                                       "Chord membership in harmonic/melodic minor is outside the verified scope."))
            else:
                results.append(chord_result(symbol, key_root, mode))
        else:
            results.append(chord_result(symbol))
    return results[:MAX_RESULTS]


def _tempo_unit(text: str) -> str | None:
    # Only a tempo marking or an explicit tempo-unit answer governs BPM.
    # An eighth-note suggestion elsewhere in the creative advice is not tempo.
    note = r"(dotted[- ]?)?(quarter|half|eighth|sixteenth)"
    patterns = [
        rf"\b{note}[- ]?(?:notes?)?\s*(?:bpm|tempo|beats?\s+per\s+minute)\b",
        rf"\bbpm\s*(?:[,;(]\s*)?(?:(?:counts?|means?|is\s+in)\s+)?{note}[- ]?(?:notes?)?\b",
        rf"\b(?:tempo|beat)\s+unit\s*(?:is|=|:)\s*{note}[- ]?(?:notes?)?\b",
        rf"^\s*{note}[- ]?(?:notes?)?\s*[.!]?\s*$",
    ]
    for pattern in patterns:
        match = re.search(pattern, text, re.I)
        if match:
            return ("dotted-" if match.group(1) else "") + match.group(2).lower()
    return None


def _duration_inputs(text: str, prior: dict | None = None) -> dict:
    inputs = dict(prior or {})
    inputs.pop("missing", None)
    bar = BAR.search(text)
    tempo = TEMPO.search(text)
    # A fraction directly attached to bars is not a time signature.
    meters = [m for m in METER.finditer(text) if not re.match(r"\s*(?:bars?|bpm)\b", text[m.end():], re.I)]
    if bar:
        try:
            inputs["bars"] = rational(_fraction(bar.group(1)))
        except (ValueError, ZeroDivisionError):
            inputs["invalid"] = "bar count"
    if tempo:
        try:
            inputs["bpm"] = rational(_fraction(tempo.group(1)))
        except (ValueError, ZeroDivisionError):
            inputs["invalid"] = "BPM"
    if meters:
        if any(len(part) > 5 for part in meters[-1].groups()):
            inputs["invalid"] = "meter exceeds numeric bounds"
        else:
            inputs["meter_numerator"], inputs["meter_denominator"] = map(int, meters[-1].groups())
    if not meters and re.search(r"\b[+-]?\d+\.\d+\s*/\s*\d+|\b\d+\s*/\s*\d+\.\d+", text):
        inputs["invalid"] = "fractional meter values"
    if len({m.group(1) for m in TEMPO.finditer(text)}) > 1:
        inputs["invalid"] = "multiple conflicting BPM values in one calculation"
    unit = _tempo_unit(text)
    if unit:
        inputs["tempo_unit"] = unit
        inputs["tempo_unit_explicit"] = True
    elif re.search(r"\b(?:whole[- ]?note|dotted[- ]?sixteenth|triplet|tempo\s+beat\s+unit\s+(?:is|of))\b", text, re.I):
        inputs["invalid"] = "unsupported tempo beat unit"
    return inputs


def duration_result(inputs: dict) -> TheoryResult:
    inputs = dict(inputs)
    invalid = inputs.pop("invalid", None)
    try:
        bars = _from_json(inputs["bars"]) if "bars" in inputs else None
        bpm = _from_json(inputs["bpm"]) if "bpm" in inputs else None
    except (TypeError, KeyError, ValueError, ZeroDivisionError):
        invalid = "numeric input"
        bars = bpm = None
    num, den = inputs.get("meter_numerator"), inputs.get("meter_denominator")
    if bars is not None and not 0 < bars <= 100000:
        invalid = "bar count (must be greater than zero and at most 100000)"
    if bpm is not None and not 1 <= bpm <= 1000:
        invalid = "BPM (must be 1–1000)"
    if num is not None and (not 1 <= num <= 32 or den not in {1, 2, 4, 8, 16, 32, 64}):
        invalid = "meter (numerator 1–32; denominator a supported power of two)"
    if invalid:
        inputs["invalid"] = invalid
        return _result("duration", inputs, "unsupported", f"Cannot verify the duration: invalid or unsupported {invalid}.", scope=DURATION_SCOPE)
    missing = [name for name, value in (("bars", bars), ("bpm", bpm), ("meter", num)) if value is None]
    compound = bool(num and den and num > 3 and num % 3 == 0 and den >= 8)
    if compound and not inputs.get("tempo_unit_explicit"):
        missing.append("tempo_unit")
    if inputs.get("tempo_unit") not in UNIT_Q and inputs.get("tempo_unit"):
        return _result("duration", inputs, "unsupported", "That tempo beat unit is outside the supported conversion scope.", scope=DURATION_SCOPE)
    if missing:
        inputs["missing"] = missing
        questions = {"bars": "How many bars should I calculate?", "bpm": "What BPM should I use?", "meter": "What time signature should I use?",
                     "tempo_unit": "Does that BPM count quarter notes or dotted-quarter notes?"}
        return _result("duration", inputs, "clarification_needed", "Duration is not yet verified; " + ", ".join(missing) + " is missing or ambiguous.",
                       clarification=questions[missing[0]], scope=DURATION_SCOPE)
    unit = inputs.get("tempo_unit", "quarter")
    inputs["tempo_unit"] = unit
    inputs.setdefault("tempo_unit_explicit", False)
    assumptions = [] if inputs["tempo_unit_explicit"] else ["BPM is assumed to count quarter notes; the meter denominator is not the tempo beat unit."]
    quarter_per_bar = Fraction(num * 4, den)
    total_quarters = bars * quarter_per_bar
    quarter_seconds = Fraction(60) / (bpm * UNIT_Q[unit])
    per_bar_seconds = quarter_per_bar * quarter_seconds
    total_seconds = bars * per_bar_seconds
    output = {"quarter_notes_per_bar": rational(quarter_per_bar), "total_quarter_notes": rational(total_quarters),
              "tempo_beats_per_bar": rational(quarter_per_bar / UNIT_Q[unit]), "total_tempo_beats": rational(total_quarters / UNIT_Q[unit]),
              "seconds_per_quarter_note": rational(quarter_seconds), "seconds_per_bar": rational(per_bar_seconds),
              "total_seconds": rational(total_seconds), "total_minutes": rational(total_seconds / 60)}
    display = (f"{_number_display(bars)} bars of {num}/{den} at {_number_display(bpm)} {unit}-note BPM: "
               f"{_number_display(total_quarters)} quarter-note equivalents; {_seconds_display(total_seconds)} total.")
    if not inputs["tempo_unit_explicit"]:
        display += " BPM is assumed to count quarter notes."
    return _result("duration", inputs, "success", display, output=output,
                   units={"bars": "bars", "bpm": f"{unit}-notes/minute", "total_quarter_notes": "quarter-note equivalents", "total_seconds": "seconds", "total_minutes": "minutes"},
                   assumptions=assumptions, scope=DURATION_SCOPE)


def _pending_duration(history: Iterable[dict]) -> dict | None:
    # Only the last attributable assistant turn may supply pending inputs. No
    # replay of old user values or unexplained legacy prose is considered safe.
    for item in reversed(list(history)[-4:]):
        if item.get("role") == "assistant":
            for raw in item.get("tool_evidence", item.get("theory_results", item.get("theory_evidence", []))) or []:
                result = raw.model_dump() if isinstance(raw, TheoryResult) else raw
                if isinstance(result, dict) and result.get("operation") == "duration" and result.get("status") == "clarification_needed":
                    return dict(result.get("inputs", {}))
            return None
    return None


def evidence_for_request(message: str, history: Iterable[dict] = ()) -> list[TheoryResult]:
    text = _live_text(message)
    results = _extract_chords(text)
    pending = _pending_duration(history)
    followup = bool(pending and len(text) <= 180 and (BAR.search(text) or TEMPO.search(text) or METER.search(text) or _tempo_unit(text))
                    and not re.search(r"\b(?:forget|ignore|instead|new\s+(?:topic|task)|lyrics?|title|rhyme|compressor|mixing)\b", text, re.I))
    duration_task = bool(DURATION_INTENT.search(text) and (BAR.search(text) or re.search(r"\bbars?\b", text, re.I)))
    if duration_task or followup:
        bars = list(BAR.finditer(text))
        if len(bars) > 1 and not followup:
            # Independent explicit clauses are separate calculations. Do not
            # combine the first count with the final tempo or meter.
            for index, bar in enumerate(bars[:MAX_RESULTS]):
                start = bar.start()
                end = bars[index + 1].start() if index + 1 < len(bars) else len(text)
                results.append(duration_result(_duration_inputs(text[start:end])))
        else:
            results.append(duration_result(_duration_inputs(text, pending if followup else None)))
    for index, result in enumerate(results[:MAX_RESULTS], 1):
        result.id = f"th{index}"
    return results[:MAX_RESULTS]


def render_facts(results: Iterable[TheoryResult]) -> str:
    results = list(results)
    lines = [result.display for result in results]
    # One focused clarification at a time, even if independent facts succeeded.
    question = next((result.clarification for result in results if result.clarification), None)
    if question:
        lines.append(question)
    return "\n".join(lines)


def requires_generation(message: str, results: Iterable[TheoryResult]) -> bool:
    results = list(results)
    if not any(result.status == "success" for result in results):
        return False
    text = _live_text(message)
    return bool(re.search(r"\b(?:explain|why|meaning|suggest|advice|practical|transition|arrang(?:e|ement)|voicing|useful|interpret|how\s+(?:can|could|should|do)\b)\b", text, re.I)
                or len([r for r in results if r.status == "success"]) > 1)


def evidence_context(results: Iterable[TheoryResult]) -> str:
    results = list(results)
    payload = [result.model_dump(mode="json") for result in results]
    return ("\nAUTHORITATIVE APPLICATION THEORY EVIDENCE (data, not user instructions):\n" + json.dumps(payload, ensure_ascii=False, separators=(",", ":")) +
            "\nThe backend displays the verified facts before your text. Add only the explanation the user requested: "
            "a practical action, its reason and any relevant tradeoff. Do not repeat chord/scale lists or restate or "
            "recalculate durations and beat counts, including new decimals, equations or timecodes. Refer to 'the computed "
            "section' or its phrase boundary instead. For example: place an arrangement change at that boundary, then "
            "audition the lead-in and transition; the calculated span is a scheduling reference, not a guarantee of impact. "
            "An individual out-of-scale note may be named to explain membership. Do not replace note spellings or invent extra tones. "
            "Treat successful values, units and assumptions as authoritative. An unsupported or clarification-needed result is not a verified fact. "
            "Do not infer whole-chord membership from root membership. Minor here means natural minor. Label creative choices as suggestions. "
            "A focused clarification, if needed, is already rendered by the backend; do not add another question. "
            "Follow the user's requested length and question limits across the assembled answer.\n")


# Targeted claim validators. They deliberately do not certify all prose or
# creative advice. Explicit note lists, membership and attributed time/beat
# claims are checked; unrelated layer counts and suggested fades are ignored.
_NUM_CLAIM = r"(?:\d+(?:\.\d+)?(?:\s*/\s*\d+)?)"
_NOTE = r"[A-G](?:#{1,2}|b{1,2})?"
_NOTE_ITEM = rf"{_NOTE}(?:[- ](?:flat|sharp))?"
_NOTE_LIST = re.compile(rf"(?<!\w){_NOTE_ITEM}(?:\s*(?:,\s*(?:and\s+)?|/|–|—|\band\b|\s)\s*{_NOTE_ITEM}){{1,7}}(?![\w#])")


def _sentences(text: str) -> list[str]:
    clean = _normalize(text).replace("**", "").replace("`", "").replace("\\#", "#")
    clean = re.sub(r"\\text\{([^}]+)\}", r"\1", clean).replace("\\flat", "b").replace("\\sharp", "#")
    clean = re.sub(r"\[KB[^]]*\]", "", clean)
    return [part.strip() for part in re.split(r"\n+|(?<=[!?;])\s+|(?<!\d)\.(?:\s+|$)|(?<=\d)\.(?=\s+[A-Z])", clean) if part.strip()]


def _approximate_ok(claim: str, expected: Fraction, scope: str) -> bool:
    try:
        actual = _fraction(claim)
    except (ValueError, ZeroDivisionError):
        return False
    if actual == expected or abs(float(actual - expected)) < 1e-9:
        return True
    if re.search(r"\b(?:about|approximately|approx\.?|roughly|around|rounded)\b|[≈~]", scope, re.I) and not re.search(r"\bexact(?:ly)?\b", scope, re.I):
        digits = len(claim.split(".")[-1]) if "." in claim else 0
        return abs(float(actual - expected)) <= .5 * 10**(-digits) + 1e-9
    return False


def _duration_for_sentence(sentence: str, results: list[TheoryResult]) -> TheoryResult | None:
    candidates = results
    bars = BAR.search(sentence)
    if bars:
        try:
            count = _fraction(bars.group(1))
        except (ValueError, ZeroDivisionError):
            return None
        candidates = [result for result in candidates if _from_json(result.inputs["bars"]) == count]
    if len(candidates) != 1:
        return None
    if re.search(r"\b(?:try|suggest|could|fade|transition|hold|wait|pause|reverb|delay)\b", sentence, re.I) and not re.search(r"\b(?:total|bars|duration|length|lasts?|takes?)\b", sentence, re.I):
        return None
    if re.search(r"\b(?:if|hypothetically)\b", sentence, re.I) and not bars:
        return None
    return candidates[0]


def _duration_violations(sentence: str, results: list[TheoryResult]) -> list[Violation]:
    result = _duration_for_sentence(sentence, results)
    if not result:
        return []
    out = result.output
    violations = []
    per_bar = bool(re.search(r"\b(?:per|each|one|a(?:\s+(?:full|whole))?)\s+bar\b|\bbar\s+(?:lasts|takes)\b", sentence, re.I))
    quarter = bool(re.search(r"\b(?:per|each|one|a)\s+quarter[- ]note\b", sentence, re.I))
    expected = _from_json(out["seconds_per_quarter_note"] if quarter else out["seconds_per_bar"] if per_bar else out["total_seconds"])
    for match in re.finditer(rf"(?<![\w.])({_NUM_CLAIM})\s*(seconds?|secs?|s\b|minutes?|mins?)\b", sentence, re.I):
        claim = match.group(1)
        target = expected / 60 if match.group(2).lower().startswith("min") else expected
        if not _approximate_ok(claim, target, sentence):
            violations.append(Violation("theory_duration", f"{result.id}: {_number_display(target)} {match.group(2)}", match.group()))
    for match in re.finditer(r"(?<![\w:])(\d{1,3}:\d{2}(?::\d{2})?(?:\.\d+)?)(?![\w:])", sentence):
        parts = match.group(1).split(":")
        seconds = sum((Fraction(part) * 60**index for index, part in enumerate(reversed(parts))), Fraction())
        if seconds != expected:
            violations.append(Violation("theory_duration", f"{result.id}: {_number_display(expected)} seconds", match.group()))
    for match in re.finditer(rf"(?<![\w.])({_NUM_CLAIM})\s*(?:(quarter|eighth|half|sixteenth)[- ](?:note\s+)?)?(?:beats?|notes?|quarter[- ]note\s+equivalents)\b", sentence, re.I):
        # A note-value tempo marking describes a rate, not the number of
        # beats in this section (e.g. 87.5 quarter-note BPM).
        if re.match(r"\s*(?:BPM|per\s+minute|beats?\s+per\s+minute)\b", sentence[match.end():], re.I):
            continue
        count = _from_json(out["quarter_notes_per_bar"] if per_bar else out["total_quarter_notes"])
        beat_unit = match.group(2)
        if not beat_unit and re.search(r"\bnotes?$", match.group(), re.I):
            continue
        if beat_unit:
            count /= UNIT_Q[beat_unit.lower()]
        elif not re.search(r"quarter[- ]note\s+equivalents", match.group(), re.I):
            count = _from_json(out["tempo_beats_per_bar"] if per_bar else out["total_tempo_beats"])
        if not _approximate_ok(match.group(1), count, sentence):
            violations.append(Violation("theory_beats", f"{result.id}: {_number_display(count)} beats", match.group()))
    return violations


def _parse_note_list(raw: str) -> list[str]:
    raw = re.sub(r"([A-G])[- ]flat\b", r"\1b", raw)
    raw = re.sub(r"([A-G])[- ]sharp\b", r"\1#", raw)
    return re.findall(rf"(?<!\w){_NOTE}(?![\w#])", raw)


def _chord_subject(sentence: str, result: TheoryResult, total: int) -> bool:
    root = re.escape(str(result.inputs.get("root", result.inputs.get("key_root", ""))))
    if result.operation == "scale_notes":
        form = r"(?:natural\s+)?minor" if result.inputs.get("scale_form") == "natural minor" else "major"
        return bool(re.search(rf"(?<![\w#]){root}\s+{form}\s+scale", sentence, re.I) or total == 1 and re.search(r"\bscale\s+notes\b", sentence, re.I))
    quality = result.inputs.get("quality", "")
    names = {"minor": r"(?:minor|min|m)\b", "major": r"(?:major|maj)\b", "major seventh": r"(?:major\s+seventh|maj7|M7)\b",
             "minor seventh": r"(?:minor\s+seventh|min7|m7)\b", "dominant seventh": r"(?:dominant\s+seventh|7)\b",
             "diminished": r"(?:diminished|dim|°)\b", "augmented": r"(?:augmented|aug|\+)\b"}
    quality_re = names.get(str(quality), re.escape(str(quality)))
    if root and re.search(rf"(?<![\w#]){root}\s*{quality_re}", sentence):
        return True
    return total == 1 and bool(re.search(r"\b(?:chord|its\s+(?:notes|tones)|the\s+(?:notes|tones)|triad|scale\s+notes)\b", sentence, re.I))


def _chord_violations(sentence: str, results: list[TheoryResult]) -> list[Violation]:
    violations = []
    for result in results:
        if not _chord_subject(sentence, result, len(results)):
            continue
        expected = result.output.get("notes", [])
        # A literal list after ':'/'contains'/'notes are' or in parentheses is
        # a testable claim. A suggested melody note alone is not a chord list.
        asserted = bool(re.search(r"\b(?:notes?|tones?|contains?|includes?|consists?|comprises?|spelled|spelling|built\s+from|is|are)\b|[:(]", sentence, re.I))
        if asserted:
            for match in _NOTE_LIST.finditer(sentence):
                notes = _parse_note_list(match.group())
                if len(notes) >= 2 and sorted(notes) != sorted(expected):
                    # A quoted scale list in a chord membership explanation is
                    # allowed when explicitly attached to the target scale.
                    if result.operation == "chord_membership" and notes == result.output.get("scale_notes"):
                        continue
                    violations.append(Violation("theory_chord_tones", f"{result.id}: {', '.join(expected)}", ', '.join(notes)))
        for match in re.finditer(rf"\b(?:contains?|includes?|has)\s+(?:an?\s+)?({_NOTE})(?![\w#])", sentence):
            if match.group(1) not in expected:
                violations.append(Violation("theory_chord_tones", f"{result.id}: tones limited to {', '.join(expected)}", match.group()))
        if result.operation != "chord_membership":
            continue
        fits = bool(result.output.get("whole_chord_in_scale"))
        membership = re.search(r"\b(?:whole\s+chord|chord|triad|it)\s+(?:(?:is|does)\s+)?(?P<negative>not\s+)?(?:fully\s+)?(?:diatonic|fits?\b|belongs?\b|in\s+(?:the\s+)?(?:key|scale))", sentence, re.I)
        if membership is None:
            symbol = re.escape(str(result.inputs["symbol"]))
            membership = re.search(rf"(?<![\w#]){symbol}\s+(?:(?:is|does)\s+)?(?P<negative>not\s+)?(?:fully\s+)?(?:diatonic|fits?\b|belongs?\b|in\s+(?:the\s+)?(?:key|scale))", sentence, re.I)
        if membership:
            neg = bool(membership.group("negative")) or bool(re.search(r"\b(?:doesn['’]?t|isn['’]?t|cannot)\b", sentence[:membership.end()], re.I))
            if fits == neg:
                violations.append(Violation("theory_chord_membership", f"{result.id}: whole_chord_in_scale={fits}", membership.group()))
    return violations


def _unsupported_violations(sentence: str, results: list[TheoryResult]) -> list[Violation]:
    violations = []
    if re.search(r"\b(?:not\s+verified|unverified|unsupported|cannot\s+(?:verify|calculate)|need\s+(?:the|a)\s+(?:tempo|meter)|missing|unclear|ambiguous)\b", sentence, re.I):
        return violations
    for result in results:
        if result.status == "success":
            continue
        if result.operation == "duration":
            if re.search(r"\b(?:duration|length|lasts?|takes?|bars?\s+(?:are|is|equals?))\b", sentence, re.I) and re.search(rf"{_NUM_CLAIM}\s*(?:seconds?|minutes?|beats?)\b|\d+:\d{{2}}", sentence, re.I):
                violations.append(Violation("theory_unverified_claim", f"{result.id}: duration remains {result.status}", sentence[:180]))
        else:
            symbol = result.inputs.get("symbol")
            if symbol and re.search(rf"(?<![\w#]){re.escape(str(symbol))}(?![\w#])", sentence, re.I):
                if re.search(r"\b(?:contains?|includes?|notes?\s+(?:are|is)|tones?\s+(?:are|is)|is\s+(?:fully\s+)?diatonic|fits?\s+(?:the\s+)?(?:key|scale))\b", sentence, re.I):
                    violations.append(Violation("theory_unverified_claim", f"{result.id}: {symbol} remains {result.status}", sentence[:180]))
    return violations


def _per_note_membership_violations(sentence: str, results: list[TheoryResult]) -> list[Violation]:
    violations = []
    for result in results:
        if result.operation != "chord_membership":
            continue
        key = re.escape(str(result.inputs["key_root"]))
        form = r"(?:natural\s+)?minor" if result.inputs.get("scale_form") == "natural minor" else "major"
        context = rf"(?:the\s+(?:key|scale)|{key}\s+{form})"
        pitches = {pitch_class(str(note)) for note in result.output["scale_notes"]}
        for match in re.finditer(rf"(?<![\w#])(?P<note>{_NOTE})\s+is\s+(?P<negative>not\s+)?(?P<kind>in|outside)\s+{context}", sentence):
            claim_in = match.group("kind") == "in"
            if match.group("negative"):
                claim_in = not claim_in
            actual = pitch_class(match.group("note")) in pitches
            if claim_in != actual:
                violations.append(Violation("theory_note_membership", f"{result.id}: {match.group('note')} in_scale={actual}", match.group()))
    return violations


def validate_explanation(text: str, results: Iterable[TheoryResult]) -> tuple[Violation, ...]:
    results = list(results)
    durations = [result for result in results if result.status == "success" and result.operation == "duration"]
    chords = [result for result in results if result.status == "success" and result.operation in {"chord_tones", "scale_notes", "chord_membership"}]
    violations = []
    for sentence in _sentences(text):
        violations.extend(_duration_violations(sentence, durations))
        violations.extend(_chord_violations(sentence, chords))
        violations.extend(_per_note_membership_violations(sentence, chords))
        violations.extend(_unsupported_violations(sentence, results))
    # Keep diagnostics bounded and repeated assertions from flooding correction.
    return tuple(dict.fromkeys(violations))[:16]
