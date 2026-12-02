"""Build a bounded, explicit phase outline for DJ set-plan requests."""
import json
import re
from collections.abc import Iterable

from app.services.knowledge import GENRE_FACTS
from app.services.response_contract import instruction_text, _NUM, _number

PLAN_INTENT_RE = re.compile(
    r"\b(?:setlist|set\s+list|set\s+(?:arc|plan)|(?:dj\s+)?set|slot)\b|"
    r"\b(?:plan|build|design|map)\b[^.!?\n]*\b(?:performance|dj)\b", re.IGNORECASE
)
DURATION_RE = re.compile(r"\b(\d{1,3})\s*[- ]?\s*(?:minutes?|mins?|min)\b", re.IGNORECASE)
HOURS_RE = re.compile(r"\b(\d+(?:\.\d+)?)\s*[- ]?\s*(?:hours?|hrs?)\b", re.IGNORECASE)
BPM_RANGE_RE = re.compile(
    r"\b(\d{2,3})(?:\s*BPM)?\s*(?:-|–|—|→|to|and)\s*(\d{2,3})\s*BPM\b", re.IGNORECASE
)
SINGLE_BPM_RE = re.compile(r"\b(?:at\s+|tempo\s+(?:of\s+)?|fixed\s+(?:at\s+)?)?(\d{2,3})\s*BPM\b", re.I)
GENRE_ALIASES = {
    "ambient": "ambient / downtempo", "downtempo": "ambient / downtempo",
    "lofi hip hop": "lo-fi hip hop", "lo fi hip hop": "lo-fi hip hop",
    "disco": "disco / nu-disco", "nu disco": "disco / nu-disco",
    "tech house": "minimal / tech house", "minimal": "minimal / tech house",
    "dnb": "drum and bass", "drum & bass": "drum and bass",
}


def _supported_outline(turns: Iterable[str]) -> bool:
    """Decline constraints that the fixed four-phase renderer cannot express.

    These are already scoped live instructions, newest first. A newer explicit
    phase count supersedes an older count; other unrepresented requirements
    remain on the model path, including during short input clarifications.
    This is a renderer capability check, not a second response contract.
    """
    turns = list(turns)
    for turn in turns:
        counts = re.findall(rf"\b({_NUM})\s*[- ]\s*(?:phases?|sections?|stages?|parts?)\b", turn, re.I)
        counts += re.findall(rf"\b(?:phase|section|stage|part)\s+count\s*(?:is|of|:|=)?\s*({_NUM})\b", turn, re.I)
        if counts:
            if any(_number(value) != 4 for value in counts):
                return False
            break
    unsupported = (
        # The renderer has no authored-layout or custom-boundary representation.
        rf"\b(?:phases?|sections?)\s+(?:named|called|labelled|labeled|titled)\b|"
        rf"\b(?:intro|outro|opening|closing|verse|chorus)\s*:|"
        r"\b\d{1,3}:[0-5]\d\s*[-–—]\s*\d{1,3}:[0-5]\d\b|"
        rf"\b\d{{1,3}}(?::[0-5]\d)?\s*[-–—]\s*\d{{1,3}}(?::[0-5]\d)?\s*(?:minutes?|mins?|min)\b|"
        rf"\b(?:first|last|next)\s+{_NUM}\s+minutes?\b|"
        # Its default arc cannot promise a quiet endpoint or instrumental scope.
        r"\bquiet(?:ly)?\b|\b(?:soft|gentle)\s+(?:opening|start|ending|finish)\b|"
        r"\binstrumental\b|\bvocal[- ]free\b|"
        r"\b(?:no|without)\s+(?:vocals?|speaking|narration|talking|mcs?)\b|"
        # It gives one general transition note, not a transition for each phase.
        r"\btransitions?\b[^.!?\n]{0,60}\b(?:each|every|per)\s+(?:phase|section)\b|"
        r"\b(?:each|every|per)\s+(?:phase|section)\b[^.!?\n]{0,60}\btransitions?\b|"
        rf"\benergy\s+(?:target\s*)?(?:(?:of|at|is)\s*)?{_NUM}\s*(?:/\s*10|out\s+of\s+10)\b"
    )
    return not any(re.search(unsupported, turn, re.I) for turn in turns)


def _genre_from_request(message: str) -> tuple[str, tuple[int, int]] | None:
    lowered = message.casefold()
    names = {name: name for name in GENRE_FACTS} | GENRE_ALIASES
    for name in sorted(names, key=len, reverse=True):
        genre = names[name]
        genre_pattern = re.escape(name).replace(r"\ ", r"[\s-]+")
        if re.search(rf"(?<!\w){genre_pattern}(?!\w)", lowered):
            match = re.search(r"(\d{2,3})\s*[-–]\s*(\d{2,3})\s*BPM", GENRE_FACTS[genre], re.IGNORECASE)
            if match:
                return genre, (int(match.group(1)), int(match.group(2)))
    return None


def _phase_minutes(duration: int) -> list[int]:
    weights = (25, 25, 35, 15)
    phases = [max(1, round(duration * weight / 100)) for weight in weights]
    while sum(phases) > duration:
        candidate = max((i for i, amount in enumerate(phases) if amount > 1), key=phases.__getitem__)
        phases[candidate] -= 1
    while sum(phases) < duration:
        phases[2] += 1
    return phases


def build_set_plan(duration_minutes: int, genre: str, bpm_low: int, bpm_high: int,
                   range_source: str, cooldown_bpm: int | None = None) -> dict:
    if duration_minutes < 4:
        raise ValueError("A four-phase plan needs a duration of at least four minutes")
    if bpm_low <= 0 or bpm_high < bpm_low:
        raise ValueError("BPM range must be positive and ordered")
    span = bpm_high - bpm_low
    first = bpm_low + round(span * 0.33)
    middle = bpm_low + round(span * 0.66)
    # A user-specified ramp retains its requested endpoint. A cooldown may
    # reduce arrangement density while tempo stays fixed.
    final = (cooldown_bpm if cooldown_bpm is not None else
             bpm_high if range_source == "user" else bpm_low + round(span * 0.33))
    lengths = _phase_minutes(duration_minutes)
    names = ("warm-up", "build", "peak", "cooldown")
    energies = (3, 6, 9, 5)
    bpm_edges = ((bpm_low, first), (first, middle), (middle, bpm_high), (bpm_high, final))
    phases = []
    start = 0
    for name, minutes, energy, (bpm_start, bpm_end) in zip(names, lengths, energies, bpm_edges):
        end = start + minutes
        phases.append({
            "phase": name,
            "start_minute": start,
            "end_minute": end,
            "bpm_start": bpm_start,
            "bpm_end": bpm_end,
            "energy_target_1_to_10": energy,
        })
        start = end
    return {
        "genre": genre,
        "duration_minutes": duration_minutes,
        "bpm_range": {"low": bpm_low, "high": bpm_high},
        "bpm_range_source": range_source,
        "range_note": ("User-specified range." if range_source == "user" else
                       "Approximate internal genre reference; confirm it against the DJ's crate and event."),
        "phases": phases,
    }


def _duration(message: str) -> int | None:
    minutes = DURATION_RE.search(message)
    if minutes:
        return int(minutes.group(1))
    hours = HOURS_RE.search(message)
    if hours:
        return round(float(hours.group(1)) * 60)
    if re.search(r"\b(?:half\s+(?:an?\s+)?hour|half-hour)\b", message, re.I):
        return 30
    if re.search(r"\b(?:an?|one)\s*[- ]\s*hour\b", message, re.I):
        return 60
    return None


def plan_for_request(message: str, history: Iterable[dict[str, str]] = ()) -> dict | None:
    """Build a complete outline, including a short answer to a prior plan turn.

    Only the current live request or an immediately continuing plan conversation
    can activate this route. Lyrics, notes and source excerpts cannot do so.
    """
    active = instruction_text(message)
    prior = [instruction_text(item["content"]) for item in history
             if item.get("role") == "user" and item.get("content")][-4:]
    starts = [index for index,turn in enumerate(prior) if PLAN_INTENT_RE.search(turn)
              and re.search(r"\b(?:plan|build|design|map|give|show|write)\b",turn,re.I)]
    plan_index = starts[-1] if starts else next((index for index,turn in enumerate(prior) if PLAN_INTENT_RE.search(turn)),None)
    # More than one missing input may arrive across consecutive answers. Stop
    # inheriting the plan when intervening user turns introduce another task.
    clarification = lambda turn: bool(_duration(turn) is not None or _genre_from_request(turn)
                                      or SINGLE_BPM_RE.search(turn)) and not re.search(
                                          r"\b(?:explain|critique|compare|define|what\s+is|why\s+does)\b", turn, re.I)
    ongoing = plan_index is not None and all(clarification(turn) for turn in prior[plan_index+1:])
    continuing = bool(ongoing and clarification(active) and (
        _duration(active) is not None or _genre_from_request(active) or SINGLE_BPM_RE.search(active)
    ))
    if not PLAN_INTENT_RE.search(active) and not continuing:
        return None
    # Prefer this turn's choices; older turns only fill unspecified inputs.
    relevant = prior[plan_index:] if plan_index is not None else []
    turns = [active, *reversed(relevant)] if continuing or PLAN_INTENT_RE.search(active) else [active]
    if not _supported_outline(turns):
        # Returning no plan also avoids fixing an incompatible four-phase
        # outline in model context. The original request/history stay intact.
        return None
    duration = next((value for turn in turns if (value := _duration(turn)) is not None), None)
    genre_match = next((value for turn in turns if (value := _genre_from_request(turn))), None)
    if duration is None or duration < 4 or not genre_match:
        return None
    genre, genre_range = genre_match
    tempo_turn = next((turn for turn in turns if BPM_RANGE_RE.search(turn) or SINGLE_BPM_RE.search(turn)), "")
    explicit_range = BPM_RANGE_RE.search(tempo_turn)
    single_bpm = SINGLE_BPM_RE.search(tempo_turn)
    if explicit_range:
        low, high = int(explicit_range.group(1)), int(explicit_range.group(2))
        range_source = "user"
    elif single_bpm:
        low = high = int(single_bpm.group(1))
        range_source = "user"
    else:
        low, high = genre_range
        range_source = "internal_genre_reference"
    if low <= 0 or high < low:
        return None
    cooldown = re.search(r"\b(?:cooldown|cool\s+down|finish|end)\b[^.!?\n]{0,40}?\b(\d{2,3})\s*BPM\b", active, re.I)
    # The end of an explicitly written ramp is already represented above.
    cooldown_bpm = int(cooldown.group(1)) if cooldown and not BPM_RANGE_RE.search(cooldown.group(0)) else None
    plan = build_set_plan(duration, genre, low, high, range_source, cooldown_bpm)
    if re.search(r"\b(?:opening\s+slot|modest\s+build|warm\s+start)\b", " ".join(turns), re.I):
        for phase,energy in zip(plan["phases"], (2,3,5,3)):
            phase["energy_target_1_to_10"] = energy
        plan["opening_slot"] = True
    return plan


def render_plan(plan: dict, message: str = "") -> str:
    """Render fixed phase data before any optional generated commentary.

    Four plain rows avoid treating a requested bullet maximum as permission to
    drop a phase. Energy changes can come from texture and arrangement even at
    a fixed tempo; the numbers are a proposed arc, not an audience guarantee.
    """
    lines = [f"{plan['duration_minutes']}-minute {plan['genre']} set ({plan['bpm_range']['low']}–{plan['bpm_range']['high']} BPM):"]
    descriptions = {
        "warm-up": "Space, lighter percussion and restrained bass.",
        "build": "Add rhythmic layers and increase musical tension.",
        "peak": "Use your strongest rhythmic and melodic material.",
        "cooldown": "Reduce density and resolve the final phrase.",
    }
    if plan.get("opening_slot"):
        descriptions["peak"] = "Keep the build modest and leave room for the next DJ."
    # Essential times/BPM/energy always survive a tight word ceiling.
    limit = re.search(r"\b(?:at\s+most|no\s+more\s+than|up\s+to|under|within|maximum(?:\s+of)?|max)\s+(\d+)\s+words?\b", instruction_text(message), re.I)
    compact = bool(limit and int(limit.group(1)) < 100)
    for phase in plan["phases"]:
        line = (f"{phase['phase'].capitalize()}: {phase['start_minute']}–{phase['end_minute']} min, "
                f"{phase['bpm_start']}→{phase['bpm_end']} BPM, energy {phase['energy_target_1_to_10']}/10.")
        if not compact:
            line += " " + descriptions[phase["phase"]]
        lines.append(line)
    if not compact:
        lines.append("Blend on phrase boundaries and manage competing basslines. Ramp tempo gradually; use a breakdown or echo bridge for a larger change.")
        if plan["bpm_range_source"] != "user":
            lines.append("The BPM range is an approximate genre reference; adapt it to your crate and the room.")
    return "\n\n".join(lines)


def plan_context(plan: dict | None) -> str:
    if plan is None:
        return ""
    return (
        "Structured set-plan outline generated from the request. Treat phase times and BPM boundaries as "
        "fixed inputs; explain or personalize musical texture and transitions without changing them. "
        "Do not invent track names.\n"
        + json.dumps(plan, ensure_ascii=False, separators=(",", ":"))
    )
