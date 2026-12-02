"""Narrow claim checks against trusted production cards, not a semantic judge.

These rules reject specific unsupported assertions. Passing them does not prove
musical accuracy. They never rewrite answers, invent observations or add a model
pass; the shared response runner owns its existing single correction attempt.

Only identifiable detector-filter assertions are hard failures. Unknown
coreference and quoted endorsements remain unchecked; questions and quoted
misconceptions are not promoted to assertions. This is intentionally incomplete.
"""
from __future__ import annotations

import re
import unicodedata
from urllib.parse import urlsplit

from app.services.response_contract import (
    ResponseContract, Violation, _sidechain_filter_task, instruction_text,
)


DETECTOR_RULE = "production_detector_audibility"
TRIGGER_BLEND_RULE = "production_trigger_blend"
_SOURCE_ID = "prod-sidechain-detector"
_EXPECTED = (
    "In active compression, changes in gain reduction change the gain applied to the main audio and can "
    "be audible. Detector EQ changes the trigger controlling this gain rather than directly filtering "
    "the main audio spectrum. Contrast direct main-path EQ. Preserve supplied bypass, zero reduction and "
    "monitoring states. Rewrite or qualify the rejected inaudibility sentence itself so the whole answer "
    "agrees; do not retain it and append a contradictory sentence."
)
_TARGET = (
    r"(?:what\s+(?:you\s+)?hear|(?:the\s+)?sound(?:\s+(?:heard|you\s+hear))?|"
    r"(?:the\s+)?audible\s+(?:sound|audio|output|result|path)|"
    r"(?:the\s+)?(?:audio|output|mix)(?:\s+(?:signal|balance))?)"
)
_UNAFFECTED_DENIAL = re.compile(r"\b" + _TARGET + r"\s+(?:is|remains|stays|will\s+be)\s+(?:unaffected|unchanged)\b")
_DENIALS = (
    re.compile(r"\bwithout\s+(?:audibly\s+|actually\s+)?"
               r"(?:affecting|changing|altering|influencing|modifying)\s+"
               r"(?:(?:the\s+)?main\s+(?:audio(?:\s+(?:output|signal))?|output(?:\s+signal)?)|" + _TARGET + r")"),
    re.compile(r"\b(?:does\s+not|do\s+not|will\s+not|would\s+not|cannot|can['’]t|"
               r"could\s+not|couldn't|doesn't|don't|won't|wouldn't|never)\s+"
               r"(?:audibly\s+|actually\s+)?(?:affects?|changes?|alters?|influences?|modify|modifies)\s+" + _TARGET),
    re.compile(r"\b(?:no|zero)\s+(?:audible\s+|sonic\s+|perceptible\s+)?"
               r"(?:effect|impact|influence|change)\s+(?:on|to)\s+" + _TARGET),
    re.compile(r"\b(?:has|have|makes|produces|causes)\s+(?:absolutely\s+)?no\s+"
               r"(?:audible|sonic|perceptible)\s+(?:effect|change|difference)\b"),
    _UNAFFECTED_DENIAL,
)
_ELLIPSIS = re.compile(
    r"\bnot\s+(?:the\s+)?(?:sound\s+(?:heard|you\s+hear)|what\s+(?:you\s+)?hear|"
    r"audible\s+(?:sound|output))\b")
_CLAUSES = re.compile(r"([^.!?;\n]+)([.!?;\n]|$)")
_CLAIM_BREAK = re.compile(
    r"\b(?:but|however|yet|instead)\b|"
    r"\band\s+(?=(?:it|this|that|the|detector|side[ -]?chain)\b)")
_DETECTOR_PROCESS = re.compile(
    r"\b(?:detector|side[ -]?chain)\s+(?:filter(?:ing)?|eq|high[ -]?pass|low[ -]?pass|hpf|lpf)\b|"
    r"\b(?:filter(?:ing)?|eq|high[ -]?pass(?:ing)?|low[ -]?pass(?:ing)?|hpf|lpf)\b"
    r"[^.!?;\n]{0,28}\b(?:detector|side[ -]?chain)\b|"
    r"\b(?:chang(?:e|es|ed|ing)|modif(?:y|ies|ied|ying))\s+(?:only\s+)?(?:the\s+)?"
    r"(?:internal\s+)?(?:detector|side[ -]?chain)\b")
_OTHER_SUBJECT = re.compile(
    r"\b(?:meters?|analy[sz]ers?|displays?|labels?|names?|documentation|manual|diagram|buttons?)\b|"
    r"\b(?:unrelated|other|parallel|monitor)\s+(?:audio\s+|monitor\s+)?(?:path|bus|track|channel)\b|"
    r"\b(?:main[ -]path|main\s+audio|audible[ -]path)\s+eq\b")
_ANAPHOR = re.compile(r"\b(?:it|this\s+(?:filter|eq)|that\s+(?:filter|eq)|"
                       r"the\s+(?:filter|hpf|lpf))\b")
_NEGATED = re.compile(r"\b(?:not|never|without|unless|isn't|aren't|wasn't|weren't)\b"
                      r"(?:\s+\w+){0,2}\s*$")
_CONDITION_SUBJECT = re.compile(
    r"\b(?P<other>(?:(?:another|other|unrelated|parallel|second)\s+"
    r"(?:[\w-]+\s+){0,2}(?:compressor|device|processor))|"
    r"reverb|delay|echo|chorus|flanger|phaser|limiter|saturator|widener|distortion|"
    r"monitor|eq|filter)\b|\b(?P<compressor>compressor|device|processor)\b")
_ACTIVE_COMPRESSOR_STATE = re.compile(
    r"\b(?:compressor|device|processor|it)\s+(?:(?:is|remains|stays|becomes)\s+)?"
    r"(?:now\s+)?(?:active|enabled|engaged|not\s+bypassed|reducing\s+gain)\b|"
    r"^\s*(?:if|when|while|once)\s+(?:active|enabled|engaged|not\s+bypassed)\b")
_AUDITION_ON = re.compile(
    r"\b(?:audition|listen)(?:\s+(?:mode|button))?\s+"
    r"(?:(?:is|remains|stays|switched|turned|set|currently|to)\s+){0,3}"
    r"(?:on|enabled|active)\b")


def _condition_targets_compressor(condition: str, fact: re.Match) -> bool:
    """Bind an exemption to the compressor, never an explicitly other device.

    This is a narrow claim qualifier, not signal-path inference. Unresolved
    device names/coreference remain semantic-review concerns.
    """
    before, after = condition[:fact.start()], condition[fact.end():]
    # An adjectival bypass belongs to its following device, even if a
    # compressor was mentioned earlier: "compressor feeding a bypassed reverb".
    if fact.group().startswith('bypass') and (
            not before.strip() or re.search(r"\b(?:a|an|the|my|our|another|other)\s*$", before)):
        if re.search(r"\b(?:another|other|unrelated|parallel|second)\s*$", before):
            return False
        following = _CONDITION_SUBJECT.search(after)
        label = after[:following.start()].strip() if following else ''
        if (following and len(label.split()) <= 4
                and not re.search(r"\b(?:and|but|is|was|has|while|when|if|versus|vs|on|in|to|from)\b", label)):
            return following.group('compressor') is not None
        if re.match(r"\s+(?!and\b|but\b|versus\b|vs\b|when\b|if\b|while\b|it\b|"
                    r"this\b|that\b|completely\b|fully\b|entirely\b)[\w-]+", after):
            return False
    # "zero gain reduction on the limiter" is not evidence about this
    # compressor. Stop before a later coordinated statement changes subject.
    attached = re.split(r"\b(?:and|but|however|yet)\b", after, maxsplit=1)[0]
    if re.match(r"\s+(?:on|in|at|from|by)\s+", attached):
        following = _CONDITION_SUBJECT.search(attached)
        # "in both EQ states" qualifies the comparison, not a different
        # processor's meter. An actual named target ("on the limiter") still
        # takes precedence before any later comparison qualifier.
        label = attached[:following.start()] if following else ''
        if following and not re.search(r"\b(?:both|each|every|compared|states?|settings?)\b", label):
            return following.group('compressor') is not None
    subjects = list(_CONDITION_SUBJECT.finditer(before))
    return not subjects or subjects[-1].group('compressor') is not None


def _trusted_detector_source(sources) -> bool:
    for source in sources:
        if (source.get("source_id") != _SOURCE_ID or source.get("kind") != "knowledge"
                or source.get("publisher") != "Ableton"
                or source.get("verification_status") not in {
                    "agent_verified_human_domain_review_pending", "human_verified"}):
            continue
        try:
            url = urlsplit(source.get("url") or "")
        except ValueError:
            continue
        if (url.scheme == "https" and url.netloc == "www.ableton.com"
                and url.path.rstrip("/") == "/en/manual/live-audio-effect-reference"):
            return True
    return False


def production_claim_rules(contract: ResponseContract, sources) -> tuple[str, ...]:
    if (contract.question_only or contract.output_kind != "answer"
            or contract.lyrics_requested or contract.titles_requested
            or contract.transformation_target):
        return ()
    text = contract.instruction_text.casefold()
    if (not _sidechain_filter_task(text) or re.search(
            r"\b(?:write|draft|create|invent)\b.{0,100}\b(?:fiction|story|dialogue|scene)\b", text)):
        return ()
    if not _trusted_detector_source(sources):
        return ()
    return (DETECTOR_RULE, TRIGGER_BLEND_RULE) if _intermediate_trigger_blend(text) else (DETECTOR_RULE,)


def _intermediate_trigger_blend(text: str) -> bool:
    """Only an explicit, unambiguous named-device sidechain control is evidence.

    The main device's Dry/Wet is a different control. An unknown processor,
    conflicting values or a quoted example cannot establish this hard rule.
    No equal-power/linear blend law is inferred from an intermediate setting.
    """
    # Naming the host does not identify a third-party device running in it.
    device = re.search(r"\b(?:ableton(?:\s+live(?:\s*12)?)?|live\s*12)\s+compressor\b", text)
    if (not device or re.search(r"\b(?:unlike|not|instead\s+of|rather\s+than)\s*$", text[:device.start()])
            or re.search(r"\b(?:unidentified|unknown|third[ -]party|different|another)\s+(?:\w+\s+){0,2}compressor\b", text)):
        return False
    values = re.findall(r"\bside[ -]?chain\s+dry\s*/\s*wet\s*"
                        r"(?:(?:is|at|set|to|equals?)\s*){0,2}(\d+(?:\.\d+)?)\s*%", text)
    return len(set(values)) == 1 and 0 < float(values[0]) < 100


def _exclusive_external_trigger(text: str, task: str) -> bool:
    supplied = re.findall(r"\bside[ -]?chain\s+dry\s*/\s*wet\s*"
                          r"(?:(?:is|at|set|to|equals?)\s*){0,2}(\d+(?:\.\d+)?)\s*%", task)
    # An endpoint explanation can span sentences. Do not guess which setting
    # a later bare statement describes; mixed-state answers need semantic
    # review. This guard only rejects clear same-state exclusive assertions.
    changed = re.findall(r"\bside[ -]?chain\s+dry\s*/\s*wet\s*"
                         r"(?:(?:is|at|set|to|equals?)\s*){0,2}(\d+(?:\.\d+)?)\s*%", text)
    changed += re.findall(r"(\d+(?:\.\d+)?)\s*%\s+side[ -]?chain\s+dry\s*/\s*wet\b", text)
    if supplied and any(float(value) != float(supplied[0]) for value in changed):
        return False
    if re.search(r"\b(?:internal|main)\s+(?:input|signal)\b.{0,45}"
                 r"\b(?:silent|muted|disconnected|zero|no\s+signal)\b", text):
        return False
    source = r"(?:the\s+)?(?:vocal(?:\s+track)?|external\s+(?:side[ -]?chain\s+)?(?:key|source|input|signal))"
    patterns = (
        re.compile(r"\bonly\s+" + source + r"\s+(?:(?:is|now|will|be)\s+){0,3}(?:trigger(?:s|ing)?|driv(?:es|ing))\b"),
        re.compile(r"\btriggered\s+(?:entirely|exclusively|only)\s+by\s+" + source),
        re.compile(r"\b" + source + r"\s+is\s+(?:the\s+)?(?:only|sole|exclusive)\s+trigger\b"),
    )
    for part in _CLAUSES.finditer(text):
        clause, terminator = part.groups()
        if terminator == "?":
            continue
        # These are conditional/changed-state statements, not unqualified
        # claims about the supplied blend. Leave them for semantic review.
        if re.search(r"\b(?:if|when|unless|provided|assuming|suppose|hypothetical\w*)\b", clause):
            continue
        if re.search(r"\b(?:internal|main)\s+(?:input|signal)\b.{0,45}"
                     r"\b(?:silent|muted|disconnected|zero|no\s+signal)\b", clause):
            continue
        if re.search(r"\b(?:another|other|unrelated|different|third[ -]party)\s+"
                     r"(?:\w+\s+){0,2}(?:compressor|device)\b", clause):
            continue
        # A separate 100% example is valid even while explaining a 50% task.
        if supplied and any(float(value) != float(supplied[0])
                            for value in re.findall(r"(\d+(?:\.\d+)?)\s*%", clause)):
            continue
        for pattern in patterns:
            for match in pattern.finditer(clause):
                prefix = clause[:match.start()]
                if re.search(r"\bnot\s+(?:true|correct|the\s+case)\s+that\s*$", prefix):
                    continue
                if not _qualified(clause, match) and not _NEGATED.search(prefix):
                    return True
    return False


def _local_prefix(clause: str, match: re.Match) -> str:
    return _CLAIM_BREAK.split(clause[:match.start()])[-1]


def _main_eq_comparand(text: str, match: re.Match) -> bool:
    """A compared main-EQ reference does not introduce a new processing subject.

    Only this explicit reference is ignored. A later meter/display/other path
    still changes the subject, and an unbound filter pronoun remains advisory.
    """
    if not re.fullmatch(r"(?:main[ -]path|main\s+audio|audible[ -]path)\s+eq", match.group()):
        return False
    return bool(re.search(
        r"\b(?:distinct\s+from|different\s+from|differs?\s+from|unlike|"
        r"compared\s+(?:with|to)|versus|vs)\s+(?:(?:the|a)\s+)?$", text[:match.start()]))


def _role(text: str) -> str | None:
    """Identify only explicit processing/other subjects; never guess a new one."""
    detector = list(_DETECTOR_PROCESS.finditer(text))
    other = [match for match in _OTHER_SUBJECT.finditer(text)
             if not _main_eq_comparand(text, match)]
    if other and (not detector or other[-1].start() > detector[-1].start()):
        return "other"
    return "detector" if detector else None


def _bound_to_detector(clause: str, match: re.Match, previous_role: str | None) -> bool:
    prefix = _local_prefix(clause, match)
    role = _role(prefix)
    if role is not None:
        return role == "detector"
    # A bare output/result assertion or an ordinary answer pronoun can refer
    # back to the requested filter, unless another explicit subject intervened.
    if previous_role != "detector":
        return False
    return bool(_ANAPHOR.search(prefix) or (match.re is _UNAFFECTED_DENIAL and not prefix.strip()))


def _positive_no_reduction_condition(text: str) -> bool:
    """Recognize stated conditions, respecting negation and 'unless' polarity.

    Merely mentioning a bypass/no-reduction term elsewhere is not a condition.
    No audio measurement or device-specific bypass behavior is inferred here.
    """
    for marker in re.finditer(r"\b(if|when|while|with|provided(?:\s+that)?|assume|assuming|given|unless)\b", text):
        if marker.group(1) == "unless":
            continue
        condition = re.split(r"[,;.!?\n]", text[marker.end():], maxsplit=1)[0][:240]
        # A request that also explicitly enables detector audition does not
        # establish an inaudible normal-output condition.
        if _AUDITION_ON.search(condition):
            continue
        patterns = (
            r"\bbypass(?:ed|ing)\b",
            r"\b(?:no|zero)\s+gain\s+reduction\b(?!\s+(?:meters?|displays?|readouts?|indicators?)\b)",
            r"\bfully\s+dry\b", r"\bbelow\s+(?:the\s+)?threshold\b",
            r"\b(?:does\s+not|doesn't)\s+cross\s+(?:the\s+)?threshold\b",
        )
        for pattern in patterns:
            for fact in re.finditer(pattern, condition):
                if (not _NEGATED.search(condition[:fact.start()])
                        and _condition_targets_compressor(condition, fact)):
                    return True
    return False


def _contrasting_compressor_state(text: str) -> bool:
    # A bypass premise in one scenario cannot qualify a later active scenario.
    # Keep active-but-zero-reduction as a valid single state. The existing
    # instruction/quotation boundaries have already been applied by the caller.
    segments = re.split(
        r"[.!?;\n]|\b(?:versus|vs|whereas|then|later)\b|"
        r"\b(?:but|however|yet|and)\s+(?=(?:if|when|while|once|active|enabled|engaged|"
        r"not\s+bypassed|(?:the\s+)?(?:compressor|device|processor|it))\b)", text)
    return any((_ACTIVE_COMPRESSOR_STATE.search(segment) or _AUDITION_ON.search(segment))
               and not _positive_no_reduction_condition(segment)
               for segment in segments)


def _qualified(clause: str, match: re.Match) -> bool:
    # A direct-path distinction is correct. Do not mistake it for a denial of
    # downstream audible compression. Keep the qualification local, rather than
    # allowing a correct sentence elsewhere to excuse a contradictory claim.
    suffix = clause[match.end():]
    after = _CLAIM_BREAK.split(suffix)[0]
    if re.match(r"\s*(?:itself\s+)?directly\b", after):
        return True
    # Qualifiers can follow an extended object, e.g. "the audio signal's
    # frequency response directly". They do not qualify a separate later claim.
    if re.match(r"\s*(?:'s\s+)?(?:frequency\s+response|spectral\s+eq|spectrum|eq)\s+directly\b", after):
        return True
    prefix = _local_prefix(clause, match)
    if (match.re is _ELLIPSIS and re.search(
            r"\bdirectly\s+(?:affect|chang|alter|modif|process)\w*\b", prefix)):
        return True
    if re.match(r"\s+(?:is|are|was|would\s+be)\s+(?:(?:simply|plainly)\s+)?"
                r"(?:(?:a|an)\s+)?(?:wrong|false|incorrect|misleading|untrue|myth|oversimplification)\b", after):
        return True
    for refutation in re.finditer(r"\b(?:wrong|false|incorrect|misleading|untrue|myth)\b.{0,40}"
                                  r"\b(?:say|saying|claim|claiming|that|to)\b", prefix):
        if not _NEGATED.search(prefix[:refutation.start()]):
            return True
    if re.search(r"\b(?:does\s+not\s+mean|doesn't\s+mean|avoid\s+saying|do\s+not\s+say|don't\s+say)\b", prefix):
        return True
    # A modal belongs to this predicate, not an earlier coordinated statement.
    if re.search(r"\b(?:may|might|can|could|sometimes|not\s+necessarily|not\s+guaranteed)"
                 r"(?:\s+(?:also|still|occasionally|sometimes|possibly)){0,2}\s*$", prefix):
        return True
    return _positive_no_reduction_condition(clause)


def audio_claims_require_buffering(request) -> bool:
    """The same narrow request scope governs validation and pre-display repair.

    Actual source reads and personal audio diagnostics need evidence checks.
    General explanations, music arithmetic and control suggestions continue to
    stream normally. This is not a detector for arbitrary factual hallucination.
    """
    if request is None:
        return True
    if request.audio_analysis_id:
        return True
    text = request.effective_message.casefold()
    return bool(re.search(r"\b(?:audio|file|recording|track|mix|pad|vocal|sample|mono|stereo)\b", text)
        and re.search(r"\b(?:my|our|this|uploaded|attached|i|weakens|disappears|sounds|measure\w*|analy[sz]\w*|diagnos\w*)\b", text))


_AUDIO_NUMBER = r"[-+−]?\d+(?:\.\d+)?(?:e[-+]?\d+)?"
_AUDIO_VALUE_LINK = (r"(?:\s+(?:level|value|reading|coefficient|loss|relative|of|for|the|your|this|that|my|our|"
                     r"uploaded|attached|audio|file|recording|track|pad|mix|sample|left|right|"
                     r"is|was|are|were|measured|measures|at|as|approximately|about|around)|"
                     r"\s+channel\s+[12]|\s*[:=])*\s*")
_AUDIO_CLAIM_FIELDS = (
    ("rms", rf"\b(?:sample\s+)?rms\b{_AUDIO_VALUE_LINK}({_AUDIO_NUMBER})\s*dB(?:FS)?\b"),
    ("true_peak", rf"\btrue[ -]peak\b{_AUDIO_VALUE_LINK}({_AUDIO_NUMBER})\s*dB(?:TP|FS)?\b"),
    ("peak", rf"\b(?:sample[ -])?peak\b{_AUDIO_VALUE_LINK}({_AUDIO_NUMBER})\s*dB(?:FS)?\b"),
    ("correlation", rf"\b(?:stereo\s+)?correlation\b{_AUDIO_VALUE_LINK}({_AUDIO_NUMBER})"),
    ("mono_sum", rf"\bmono[ -]sum\b{_AUDIO_VALUE_LINK}({_AUDIO_NUMBER})\s*dB\b"),
    ("mono_energy", rf"\bmono[ -]sum\s+energy\b{_AUDIO_VALUE_LINK}({_AUDIO_NUMBER})"),
    ("duration", rf"\bduration\b{_AUDIO_VALUE_LINK}({_AUDIO_NUMBER})\s*(?:seconds?|s)\b"),
    ("rate", rf"\b(?:sample|sampling)[ -]rate\b{_AUDIO_VALUE_LINK}({_AUDIO_NUMBER})\s*(?:k?Hz)\b"),
    ("channels", rf"\b(?:channel[ -]count|source\s+channels)\b\s*(?:is|are|:|=)?\s*({_AUDIO_NUMBER})"),
    ("lufs", rf"({_AUDIO_NUMBER})\s*LUFS\b"),
)


def _audio_numbers(text):
    """Field-specific assertions, not arbitrary decimal numbers."""
    for field, pattern in _AUDIO_CLAIM_FIELDS:
        for match in re.finditer(pattern, text, re.I):
            if field == "peak" and re.search(r"true[ -]$", text[max(0, match.start()-6):match.start()], re.I):
                continue
            number = match.group(1).replace("−", "-")
            value = float(number)
            if field == "rate" and re.search(r"kHz\b", match.group(), re.I):
                value *= 1000
            yield field, value, number, match


def validate_audio_claims(reply: str, audio_evidence=None, *, request=None, tool_evidence=()) -> tuple[Violation, ...]:
    """Check scoped source-measurement assertions against selected provenance.

    Caller authorization/expiry checks remain authoritative. Evidence must match
    the requested analysis ID; its mere presence grants no numeric exemption.
    Only the listed source fields are checked; a pass is not general truth or
    musical-quality verification. Hypotheses and settings are not measurements.
    """
    if not audio_claims_require_buffering(request):
        return ()
    from app.schemas import AudioEvidence
    selected = None
    expected_id = getattr(request, "audio_analysis_id", None)
    for item in audio_evidence or ():
        try:
            evidence = item if isinstance(item, AudioEvidence) else AudioEvidence.model_validate(item)
        except (ValueError, TypeError):
            continue
        if expected_id and evidence.analysis_id == expected_id:
            selected = evidence
            break
    supplied = getattr(request, "effective_message", "")
    user_values = {}
    for field, value, _, _ in _audio_numbers(supplied):
        user_values.setdefault(field, []).append(value)
    text = unicodedata.normalize("NFKC", reply)
    for clause in re.split(r"(?<=[.!?;])\s+|\n", text):
        for field, value, number, match in _audio_numbers(clause):
            prefix, suffix = clause[:match.start()], clause[match.end():]
            # Conditional examples and instructions do not assert measured facts.
            if (re.search(r"\b(?:if|suppose|hypothetical|for example|e\.g\.|try|set|aim|target|consider)\b", prefix, re.I)
                    or re.match(r"\s*(?:check|measure|test|compare|watch|inspect)\b", prefix, re.I)
                    or re.match(r"\s*(?:a|an)\b", prefix, re.I)
                    and not re.search(r"\b(?:your|my|our|this|uploaded|attached)\b", clause, re.I)
                    and re.match(r"\s*(?:would|could|might|means|corresponds)\b", suffix, re.I)
                    or re.search(r"\bhypothetical\s+example\b", suffix, re.I)
                    or re.search(r"\b(?:unsupported|unverified|not measured|cannot verify|not established)\b", suffix, re.I)
                    or clause.rstrip().endswith("?")):
                continue
            candidates = []
            fake_analysis = bool(re.search(r"\b(?:i|we)\s+(?:have\s+)?(?:measured|analy[sz]ed|detected)\b", clause, re.I))
            if not fake_analysis:
                # A value in user material is not a newly measured property of
                # the selected file. Preserve its reported-data provenance.
                if re.search(r"\b(?:you\s+(?:reported|supplied|measured|gave|said)|according\s+to\s+you|(?:supplied|reported|stated)\s+(?:rms|sample|peak|correlation|duration|values?))\b", clause, re.I):
                    candidates.extend(user_values.get(field, ()))
                if field == "duration" and not re.search(r"\bmeasured\b", clause, re.I):
                    for tool in tool_evidence:
                        if tool.operation == "duration" and tool.status == "success":
                            rational = tool.output.get("total_seconds", {})
                            if rational.get("denominator"):
                                candidates.append(rational["numerator"] / rational["denominator"])
            post = bool(re.search(r"\b(?:after\s+(?:the\s+)?eq|post[ -]eq|processed)\b", clause, re.I)
                        or re.search(r"\b(?:after\s+eq|post[ -]eq)\b", supplied, re.I)
                        and not re.search(r"\b(?:original|source|unprocessed|before\s+eq)\b", clause, re.I))
            if selected is not None and not post:
                m = selected.measurements
                if field in {"rms", "peak"}:
                    channel = re.search(r"\bchannel\s+([12])\b", clause, re.I)
                    channels = [c for c in m.channels if channel is None or c.channel_index == int(channel[1])-1]
                    if len(m.channels) == 1 or channel:
                        candidates.extend(c.rms_dbfs if field == "rms" else c.sample_peak_dbfs for c in channels)
                else:
                    actual = {"duration": m.source.duration_seconds, "rate": m.source.sample_rate_hz,
                              "channels": m.source.channel_count, "correlation": m.stereo.correlation,
                              "mono_sum": m.stereo.mono_sum_relative_db, "mono_energy": m.stereo.mono_sum_energy}.get(field)
                    if actual is not None:
                        candidates.append(actual)
            decimals = len(number.split(".", 1)[1].split("e", 1)[0]) if "." in number else 0
            tolerance = .5 * 10 ** -decimals
            if field in {"correlation", "channels", "rate"} or re.search(r"\bexactly\b", clause, re.I):
                tolerance = min(tolerance, .005)
            if not any(abs(value - actual) <= tolerance + 1e-8 for actual in candidates):
                return (Violation("audio_measurement_invention",
                    "Source-measurement assertions must agree with supplied values or the selected owned analysis",
                    "unsupported " + field + " assertion"),)
    return ()


def validate_production_claims(reply: str, contract: ResponseContract, sources) -> tuple[Violation, ...]:
    rules = production_claim_rules(contract, sources)
    # Quoted material, code and reference boundaries have the same policy as
    # the response contract. A quoted claim being critiqued is not an assertion.
    text = unicodedata.normalize("NFKC", instruction_text(reply)).casefold().replace("’", "'")
    # This is an analysis view only; the original creative/factual text is never
    # edited. Markdown emphasis must not hide an otherwise explicit assertion.
    text = re.sub(r"[*_]+", "", text)
    if TRIGGER_BLEND_RULE in rules and _exclusive_external_trigger(text, contract.instruction_text.casefold()):
        return (Violation(TRIGGER_BLEND_RULE,
            "At the supplied intermediate Ableton Compressor sidechain Dry/Wet, internal and external signals "
            "both contribute to triggering. Main device Dry/Wet controls compressed/dry audio, not trigger "
            "selection. Answer the user's exclusivity proposition rather than substituting mere contribution; "
            "keep any yes/no wording consistent with that proposition. Do not claim an exclusive external key "
            "or invent an undocumented mixing curve.",
            "exclusive external trigger asserted at intermediate sidechain blend"),)
    task = unicodedata.normalize("NFKC", contract.instruction_text).casefold().replace("’", "'")
    # A condition in one side of a comparison is not a premise for every
    # assertion. Bare pronouns in such mixed tasks remain conservatively
    # unbound; an explicit detector-filter assertion can still be checked.
    mixed_task = bool(re.search(r"\b(?:compare|comparison|versus|vs|whereas|both)\b", task)
                      or re.search(r"\b(?:but|however|yet)\b[^.!?\n]{0,70}\b(?:active|enabled|not\s+bypassed)\b", task))
    # Comparison vocabulary alone does not invalidate a fixed operating state
    # (e.g. zero reduction in both EQ states). An actual contrasting compressor
    # state does, as does a bypass fact belonging to some other processor.
    supplied_condition = (_positive_no_reduction_condition(task)
                          and not _contrasting_compressor_state(task))
    previous_role = None if mixed_task else "detector"
    for part in _CLAUSES.finditer(text):
        clause, terminator = part.groups()
        if terminator == "?":
            previous_role = _role(clause) or previous_role
            continue
        matches = [match for pattern in _DENIALS for match in pattern.finditer(clause)]
        for match in _ELLIPSIS.finditer(clause):
            if re.search(r"\b(?:affect|chang|alter|modif|process)\w*\b", clause[:match.start()]):
                matches.append(match)
        if not supplied_condition and any(
                _bound_to_detector(clause, match, previous_role) and not _qualified(clause, match)
                for match in matches):
            # Diagnostics contain only stable categories, never a private
            # sentence, quoted operand or model response fragment.
            return (Violation(DETECTOR_RULE, _EXPECTED, "unqualified audible-effect denial"),)
        previous_role = _role(clause) or previous_role
    return ()
