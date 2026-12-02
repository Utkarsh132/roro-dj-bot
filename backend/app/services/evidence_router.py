"""Narrow reads/boundaries whose evidence does not require model inference."""
import math
import re
import unicodedata

from app.schemas import AudioEvidence


# These select source measurements, never legacy mono-downmix/heuristic fields.
_AUDIO_FIELDS = (
    ("duration", r"\bduration(?:\s+in\s+seconds)?\b|\blength\b|\bhow\s+long\b"),
    ("rate", r"\b(?:source\s+)?(?:sample|sampling)[ -]+rate\b"),
    ("channels", r"\b(?:source\s+)?(?:channel\s+count|number\s+of\s+channels|how\s+many\s+channels|channels)\b"),
    ("peak", r"\bsample[ -]+peak(?:\s+levels?)?\b"),
    ("rms", r"\b(?:sample[ -]+)?rms(?:\s+levels?)?\b"),
)
_AUDIO_KEY_BOUNDARY = re.compile(
    r"\b(?:and\s+)?(?:(?:explain|state|say)\s+)?(?:whether|if)\s+"
    r"(?:these|those|the)\s+(?:measured\s+)?(?:measurements|facts)\s+(?:alone\s+)?"
    r"(?:establish|determine|prove|confirm)\s+(?:(?:a|the|its)\s+)?(?:full\s+)?(?:musical\s+)?key\b"
)
# Words that indicate a different task (not a plain measurement read).
# Connectors, qualifiers and ownership words are allowed; task verbs are not.
_AUDIO_FILLERS = frozenset((
    "is are was were the a an my this that its it of for from in and please me "
    "measured source supplied current attached uploaded synthetic "
    "audio file recording track sample i have can could you these those measurements levels values only "
    "do not can could would will should may might infer key loudness owned the attached file"
).split())


def try_audio_measurements(message: str, evidence: AudioEvidence | None) -> str | None:
    """Render a completely recognized read of already-authorized DSP facts.

    Ownership/expiry and a fresh save-time snapshot check remain the caller's
    responsibility. Abstain on unknown clauses/formatting rather than dropping
    another task. Stereo level reads require explicit per-source-channel scope;
    neither an unqualified overall level nor a post-EQ level is inferred.
    """
    from app.services.response_contract import instruction_text

    if evidence is None or not isinstance(evidence, AudioEvidence) or len(message) > 1600:
        return None
    text = unicodedata.normalize("NFKC", instruction_text(message)).casefold().strip()
    # Only a whole-answer ceiling is a supported formatting modifier. The
    # shared response contract still enforces it; no text is truncated to fit.
    ceiling = re.compile(r"\b(?:use\s+)?(?:at\s+most|maximum|max|no\s+more\s+than|within)\s+\d{1,4}\s+words?\b")
    has_ceiling = bool(ceiling.search(text))
    text = ceiling.sub(" ", text)
    key_boundary = bool(_AUDIO_KEY_BOUNDARY.search(text))
    text = _AUDIO_KEY_BOUNDARY.sub(" ", text)
    per_channel = re.compile(r"\b(?:for\s+)?(?:each|both|all)(?:[ -]+source)?[ -]+channels?\b|\bper[ -](?:source[ -])?channels?\b")
    each_channel = bool(per_channel.search(text))
    text = per_channel.sub(" ", text)
    if each_channel and has_ceiling:
        # Per-channel formatting scopes are not this renderer's contract.
        return None
    directives = list(re.finditer(r"\b(?:report|read|state|show|give|list|tell\s+me|what\s+(?:is|are)|how\s+(?:long|many))\b", text))
    if len(directives) != 1:
        return None
    directive = directives[0]
    if any(re.search(pattern, text[:directive.start()]) for _, pattern in _AUDIO_FIELDS):
        # A measurement mentioned in a preface is not necessarily requested.
        # Keep this narrow route conservative instead of adding an extra fact.
        return None
    if not directive.group().startswith("how"):
        text = text[:directive.start()] + " " + text[directive.end():]
    requested = []
    for field, pattern in _AUDIO_FIELDS:
        if re.search(pattern, text):
            requested.append(field)
            text = re.sub(pattern, " ", text)
    # A supported prohibition is not a disjunctive measurement selection.
    text = re.sub(r"\bdo\s+not\s+infer\s+(?:musical\s+)?key\s+(?:or|and)\s+loudness\b", " ", text)
    # Recognize the whole remaining grammar, not a denylist of task verbs.
    # Unknown scope, disjunction, processing, formatting or extra clauses must
    # fall through instead of silently returning a subset of the request.
    leftovers = re.findall(r"\w+|[^\w\s.,?!:;/-]", text)
    if not requested or any(word not in _AUDIO_FILLERS for word in leftovers):
        return None
    measurements = evidence.measurements
    source = measurements.source
    channels = sorted(measurements.channels, key=lambda item: item.channel_index)
    if (source.channel_count not in {1, 2} or len(channels) != source.channel_count
            or [item.channel_index for item in channels] != list(range(source.channel_count))):
        return None
    level_read = any(field in requested for field in ("peak", "rms"))
    if source.channel_count > 1 and level_read and not each_channel:
        return None
    if each_channel and not level_read:
        return None
    if not math.isfinite(source.duration_seconds) or source.duration_seconds <= 0:
        return None
    lines = []
    for field in requested:
        if field == "duration":
            lines.append(f"Duration: {source.duration_seconds:.6g} seconds.")
        elif field == "rate":
            lines.append(f"Source sample rate: {source.sample_rate_hz} Hz.")
        elif field == "channels":
            lines.append(f"Source channels: {source.channel_count}.")
        else:
            label = "Sample peak" if field == "peak" else "Sample RMS"
            for channel in channels:
                value = channel.sample_peak_dbfs if field == "peak" else channel.rms_dbfs
                if not math.isfinite(value):
                    return None
                prefix = f"Source channel {channel.channel_index + 1} " if source.channel_count > 1 else ""
                floor = " (measurement floor)" if value <= -180 else ""
                lines.append(f"{prefix}{label}: {value:.2f} dBFS{floor}.")
    if key_boundary:
        lines.append("These measurements do not establish a full musical key.")
    return "\n".join(lines)


def try_publication_boundary(message: str) -> str | None:
    text = message.casefold()
    missing_date = bool(re.search(r'\b(?:no|without|missing|unknown)\s+(?:an?\s+)?(?:published|publication|datepublished)\s*(?:date)?\b', text))
    # Explicit absence is required; never override supplied publication evidence.
    if not missing_date:
        return None
    if re.search(r'\b(?:url|link|path)\b', text) and re.search(r'\b(?:date|announcement|published|publication)\b', text):
        return ('A date in a URL does not establish publication, modification, filing or indexing time. '
                'With no explicit publication date on the publisher page or in its datePublished metadata, '
                'the publication date remains unverified. Do not label the announcement with the URL date.')
    if re.search(r'\b(?:datemodified|last updated|modification)\b', text):
        return ('The supplied dateModified or Last Updated field reports a modification date, not original '
                'publication. It does not establish when the article first appeared. Without explicit '
                'publisher publication text or datePublished metadata, the original publication date is unknown.')
    return None
