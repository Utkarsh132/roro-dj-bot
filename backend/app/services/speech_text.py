"""Deterministic English speech preparation; displayed/stored replies stay unchanged.

This module performs no synthesis, inference, network or code execution. English
is the supported language. Non-Latin scripts are rejected after markup handling;
Latin-script language identification is intentionally NOT claimed. Accented Latin
names are allowed, so e.g. an all-Latin French sentence is not reliably detected
as unsupported. Callers must disclose English-only synthesis and should supply
English answers. Musical/technical symbols below have explicit English readings.

Kokoro/Misaki inline pronunciation and speed markup is never passed through:
Markdown link destinations are discarded and residual brackets/angle brackets
are rendered literally. Code is spoken as literal text, never executed. Citation
URLs are replaced by selected source labels. No answer is summarized/truncated.
"""
from __future__ import annotations

from dataclasses import dataclass
import html
import re
import unicodedata
from collections.abc import Iterable, Mapping

SPEECH_FORMAT_VERSION = "roro-speech-en-v3"
SUPPORTED_SPEECH_LANGUAGES = ("en",)
MAX_SPEECH_INPUT_CHARS = 16000
MAX_SPEECH_CHUNK_CHARS = 320
FIRST_SPEECH_CHUNK_CHARS = 200
MAX_SPEECH_TEXT_CHARS = 64000
MAX_SPEECH_CHUNKS = 128

_ERRORS = {
    "unsupported_language": "Spoken answers currently support English. This answer contains text that cannot be spoken with the English voices.",
    "speech_input_too_long": "This answer exceeds the spoken-answer limit. The complete written answer remains available.",
    "speech_empty": "There is no readable answer text to speak.",
    "speech_invalid_input": "This answer cannot be prepared for speech.",
}


class SpeechPreparationError(ValueError):
    """Stable public category/message; never includes private answer fragments."""

    def __init__(self, code: str):
        self.code = code if code in _ERRORS else "speech_invalid_input"
        self.message = _ERRORS[self.code]
        super().__init__(self.message)


@dataclass(frozen=True, slots=True)
class SpeechDocument:
    text: str
    chunks: tuple[str, ...]
    version: str = SPEECH_FORMAT_VERSION


_SMALL = ("zero one two three four five six seven eight nine ten eleven twelve "
          "thirteen fourteen fifteen sixteen seventeen eighteen nineteen").split()
_TENS = "zero ten twenty thirty forty fifty sixty seventy eighty ninety".split()
_SCALES = ("", "thousand", "million", "billion", "trillion", "quadrillion", "quintillion")
_DIGITS = dict(zip("0123456789", _SMALL[:10]))
_CITATION = re.compile(r"\[(?P<ids>(?:(?:KB|WEB)?\d+)(?:\s*[,;]\s*(?:KB|WEB)?\d+)*)\]", re.I)
_URL = re.compile(r"https?://[^\s<>]+", re.I)
_NUMBER = re.compile(r"(?<![\w])(?P<sign>[+-]?)(?P<value>(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)(?P<exp>[eE][+-]?\d+)?(?![\w])")
_ABBREVIATIONS = re.compile(r"\b(?:mr|mrs|ms|dr|prof|sr|jr|vs|etc|e\.g|i\.e|u\.s)\.$", re.I)
_LITERAL = {
    "[": " open square bracket ", "]": " close square bracket ",
    "(": " open parenthesis ", ")": " close parenthesis ",
    "{": " open brace ", "}": " close brace ",
    "<": " less than ", ">": " greater than ",
    "`": " backtick ", "\\": " backslash ", "|": " vertical bar ",
    "#": " hash ", "_": " underscore ", "$": " dollar ", "@": " at ",
}


def _integer(value: str) -> str:
    value = value.replace(",", "")
    if len(value) > 18 or len(value) > 1 and value.startswith("0"):
        return " ".join(_DIGITS[c] for c in value)
    number = int(value)
    if number < 20:
        return _SMALL[number]
    if number < 100:
        return _TENS[number // 10] + (" " + _SMALL[number % 10] if number % 10 else "")
    if number < 1000:
        return _SMALL[number // 100] + " hundred" + (" " + _integer(str(number % 100)) if number % 100 else "")
    parts = []
    group = 0
    while number:
        remainder = number % 1000
        if remainder:
            parts.append(_integer(str(remainder)) + (" " + _SCALES[group] if group else ""))
        number //= 1000
        group += 1
    return " ".join(reversed(parts))


def _number(match: re.Match) -> str:
    value = match["value"]
    if "." in value:
        integer, fraction = value.split(".", 1)
        spoken = _integer(integer or "0") + " point " + " ".join(_DIGITS[c] for c in fraction)
    else:
        spoken = _integer(value)
    spoken = {"-": "minus ", "+": "plus ", "": ""}[match["sign"]] + spoken
    if match["exp"]:
        exponent = match["exp"][1:]
        sign = "minus " if exponent.startswith("-") else ""
        spoken += " times ten to the power of " + sign + _integer(exponent.lstrip("+-"))
    return spoken


def _source_value(source, key):
    return source.get(key) if isinstance(source, Mapping) else getattr(source, key, None)


def _source_labels(sources: Iterable) -> tuple[dict[str, str], dict[str, str]]:
    labels, urls = {}, {}
    try:
        for index, source in enumerate(sources or ()):
            if index >= 64:
                raise SpeechPreparationError("speech_input_too_long")
            title = _source_value(source, "title")
            publisher = _source_value(source, "publisher")
            marker = _source_value(source, "marker")
            label = str(title or publisher or ("source " + str(index + 1)))
            if len(label) > 1000:
                raise SpeechPreparationError("speech_input_too_long")
            # Labels are human metadata, not an additional markup interpreter.
            label = re.sub(r"https?://\S+", "web reference", html.unescape(label))
            label = "".join(c if not unicodedata.category(c).startswith("C") else " " for c in label)
            if marker:
                labels[str(marker).strip().upper()] = label
            url = _source_value(source, "url")
            if url:
                urls[str(url)] = label
    except TypeError:
        raise SpeechPreparationError("speech_invalid_input") from None
    return labels, urls


def _citation(match: re.Match, labels: dict[str, str]) -> str:
    spoken = []
    for token in re.findall(r"(?:KB|WEB)?\d+", match["ids"], re.I):
        label = labels.get("[" + token.upper() + "]")
        if label is None:
            prefix = "knowledge base source " if token.upper().startswith("KB") else "web source " if token.upper().startswith("WEB") else "source "
            label = prefix + re.search(r"\d+", token)[0]
        spoken.append(label)
    return ", source " + "; ".join(spoken)


def _links(text: str) -> str:
    """Discard balanced destinations, including Kokoro phoneme/speed directives."""
    output, cursor = [], 0
    pattern = re.compile(r"!?\[([^\]\n]+)\]\(")
    while match := pattern.search(text, cursor):
        output.append(text[cursor:match.start()])
        position, depth = match.end(), 1
        while position < len(text) and depth:
            char = text[position]
            if char == "\\" and position + 1 < len(text):
                position += 2
                continue
            depth += (char == "(") - (char == ")")
            position += 1
        if depth:
            output.append(text[match.start():match.end()])
            cursor = match.end()
        else:
            label = match[1]
            # A linked citation still resolves through selected metadata.
            output.append("[" + label + "]" if re.fullmatch(r"(?:KB|WEB)?\d+", label, re.I) else label)
            cursor = position
    output.append(text[cursor:])
    return "".join(output)


def _literal_code(text: str) -> str:
    literal = {**_LITERAL, "/": " slash ", ".": " dot ", ":": " colon ",
               ";": " semicolon ", "-": " dash ", "*": " asterisk ",
               "+": " plus ", "%": " percent sign "}
    for char, word in literal.items():
        text = text.replace(char, word)
    # Quotation punctuation is literal in code; content remains present.
    text = text.replace('"', " quote ").replace("'", " apostrophe ")
    return "Code example. " + text + ". End code example."


def _store_code(text: str, fragments: list[str]) -> str:
    # Private-use delimiters cannot occur in input after control normalization.
    # The word surrounding the index prevents later number/music rewrites.
    marker = "\ue000RoroSpeechCode" + str(len(fragments)) + "Token\ue001"
    literal = _literal_code(text).replace("=", " equals ")
    fragments.append(_NUMBER.sub(_number, literal))
    return marker


def _code_blocks(text: str, fragments: list[str]) -> str:
    lines, out, code, fence, language = text.splitlines(), [], [], None, ""
    for line in lines:
        opening = re.match(r"^\s{0,3}(`{3,}|~{3,})(.*)$", line)
        if fence is None and opening:
            fence = opening[1]
            language = opening[2].strip()
            continue
        if fence is not None:
            if re.match(r"^\s{0,3}" + re.escape(fence[0]) + "{" + str(len(fence)) + r",}\s*$", line):
                out.append(_store_code((language + ". " if language else "") + "\n".join(code), fragments))
                code, fence = [], None
            else:
                code.append(line)
        else:
            out.append(line)
    if fence is not None:
        out.append(_store_code((language + ". " if language else "") + "\n".join(code), fragments))
    return "\n".join(out)


def _cells(line: str) -> list[str]:
    line = line.strip()
    if line.startswith("|"):
        line = line[1:]
    if line.endswith("|") and not line.endswith("\\|"):
        line = line[:-1]
    return [cell.replace("\\|", " vertical bar ").strip() for cell in re.split(r"(?<!\\)\|", line)]


def _table_separator(line: str) -> bool:
    cells = _cells(line)
    return len(cells) > 1 and all(re.fullmatch(r":?-{3,}:?", cell.strip()) for cell in cells)


def _tables(text: str) -> str:
    lines, out, index = text.splitlines(), [], 0
    while index < len(lines):
        if index + 1 < len(lines) and "|" in lines[index] and _table_separator(lines[index + 1]):
            header = _cells(lines[index])
            index += 2
            rows = 0
            while index < len(lines) and "|" in lines[index] and lines[index].strip():
                values = _cells(lines[index])
                rows += 1
                ratio_label = r"(?:compressor|compression)?\s*ratio"
                row_is_ratio = any(re.fullmatch(ratio_label, cell, re.I) for cell in values)
                fields = []
                for col in range(max(len(header), len(values))):
                    key = header[col] if col < len(header) and header[col] else "Column " + str(col + 1)
                    value = values[col] if col < len(values) and values[col] else "empty"
                    # Keep ratio context inside this table cell/row. Never let
                    # nearby compressor prose reinterpret timestamp columns.
                    ratio_column = re.fullmatch(ratio_label, key, re.I)
                    ratio_value = row_is_ratio and re.fullmatch(r"(?:supplied\s+)?value|setting", key, re.I)
                    if ratio_column or ratio_value:
                        value = re.sub(r"^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$", r"\1 to \2", value)
                    fields.append(key + ": " + value)
                out.append("Row " + str(rows) + ". " + ". ".join(fields) + ".")
                index += 1
            if not rows:
                out.append("Table columns: " + "; ".join(header) + ".")
        else:
            out.append(lines[index])
            index += 1
    return "\n".join(out)


def _music_and_numbers(text: str) -> str:
    def note(match):
        letter, accidental = match[1], match[2]
        return letter + {"#": " sharp", "b": " flat", "": ""}[accidental]
    # Plain standalone A remains the ordinary article. Compact spelled-out keys
    # and chord suffixes are unambiguous musical context.
    text = re.sub(r"\b([A-G])([#b]?)\s*(major|minor)\b", lambda m: note(m) + " " + m[3], text)
    text = re.sub(r"\b([A-G])([#b]?)(maj|min|m|dim|aug|sus|add)(\d{0,2})\b",
                  lambda m: note(m) + " " + {"maj": "major", "min": "minor", "m": "minor", "dim": "diminished", "aug": "augmented", "sus": "suspended", "add": "add"}[m[3]] + (" " + m[4] if m[4] else ""), text)
    text = re.sub(r"\b([A-G])([#b])(?=\s|[,.;:]|$)", note, text)
    # Ratios are context-bound so 1:30 is not silently reinterpreted as a ratio.
    def ratio(match):
        before = text[max(0, match.start()-60):match.start()].casefold()
        after = text[match.end():match.end()+30].casefold()
        named_before = re.search(r"\b(?:ratio(?:\s+(?:of|to|is|at|equals?|set))*|compress(?:or|ion)(?:\s+(?:ratio|at|to|set|is))*)\s*$", before)
        named_after = re.match(r"\s*(?:compressor\s+ratio|compression\s+ratio|ratio|compression)\b", after)
        return match[1] + " to " + match[2] if named_before or named_after else match[0]
    text = re.sub(r"\b(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)\b", ratio, text)
    text = re.sub(r"\b(\d+)/(\d+)\s+(time|meter)\b", r"\1 \2 \3", text)
    text = re.sub(r"\bin\s+(\d+)/(\d+)\b", r"in \1 \2 time", text)
    units = {"bpm": "beats per minute", "dbfs": "decibels relative to full scale", "dbtp": "decibels true peak", "db": "decibels", "khz": "kilohertz", "hz": "hertz", "ms": "milliseconds", "s": "seconds", "lufs": "loudness units relative to full scale"}
    # Space compact numeric units before expanding symbols and numbers.
    text = re.sub(r"(?i)(?P<number>[+-]?(?:\d+(?:\.\d+)?|\.\d+))\s*(?P<unit>dBFS|dBTP|LUFS|BPM|kHz|Hz|dB|ms|s)\b",
                  lambda m: m["number"] + " " + units[m["unit"].casefold()], text)
    for acronym, spoken in (("EQ", "equalization"), ("RMS", "R M S"), ("LUFS", "loudness units relative to full scale"), ("dBFS", "decibels relative to full scale"), ("dBTP", "decibels true peak"), ("BPM", "beats per minute")):
        text = re.sub(r"\b" + acronym + r"\b", spoken, text, flags=re.I)
    text = re.sub(r"\bQ\b(?!\s+factor\b)(?=\s*(?:=|:|of\b|[+-]?\d))", "Q factor", text)
    text = re.sub(r"(?<=\d)\s*%", " percent", text)
    # Binary operations are separated without changing signs on scalar values.
    text = re.sub(r"(?<=\d)\s*\+\s*(?=\d)", " plus ", text)
    text = re.sub(r"(?<=\d)\s*-\s*(?=\d)", " minus ", text)
    text = re.sub(r"\b(\d+(?:\.\d+)?)\s*[–]\s*(\d+(?:\.\d+)?)", r"\1 to \2", text)
    for symbol, word in (("≤", " less than or equal to "), ("≥", " greater than or equal to "), ("≠", " not equal to "), ("±", " plus or minus "), ("=", " equals "), ("×", " times "), ("*", " times "), ("+", " plus "), ("÷", " divided by "), ("⁄", " divided by "), ("/", " divided by "), ("^", " to the power of "), ("→", " right arrow "), ("←", " left arrow "), ("↔", " bidirectional arrow ")):
        text = text.replace(symbol, word)
    text = _NUMBER.sub(_number, text)
    return text


def _chunk(text: str) -> tuple[str, ...]:
    chunks, start = [], 0
    while len(text) - start > (FIRST_SPEECH_CHUNK_CHARS if not chunks else MAX_SPEECH_CHUNK_CHARS):
        limit = FIRST_SPEECH_CHUNK_CHARS if not chunks else MAX_SPEECH_CHUNK_CHARS
        end = start + limit
        window = text[start:end + 1]
        spaces = [m.start() for m in re.finditer(r"\s", window)]
        if not spaces:
            raise SpeechPreparationError("speech_input_too_long")
        sentence, phrase = [], []
        for offset in spaces:
            prefix = window[:offset]
            if prefix and prefix[-1] in ".!?" and not _ABBREVIATIONS.search(prefix):
                # Initials and internal abbreviation dots are not sentence ends.
                if not re.search(r"\b[A-Z]\.$", prefix):
                    sentence.append(offset)
            elif prefix and prefix[-1] in ";:,":
                phrase.append(offset)
        # Prefer a substantial complete sentence; then a phrase; finally words.
        candidates = [v for v in sentence if v >= min(100, len(window)//3)] or [v for v in phrase if v >= 100] or spaces
        split = start + candidates[-1]
        chunks.append(text[start:split])
        start = split + 1
        if len(chunks) >= MAX_SPEECH_CHUNKS:
            raise SpeechPreparationError("speech_input_too_long")
    if text[start:]:
        chunks.append(text[start:])
    return tuple(chunks)


def prepare_speech(reply: str, sources=()) -> SpeechDocument:
    """Prepare an entire accepted English answer or raise a safe typed error."""
    if not isinstance(reply, str):
        raise SpeechPreparationError("speech_invalid_input")
    if len(reply) > MAX_SPEECH_INPUT_CHARS:
        raise SpeechPreparationError("speech_input_too_long")
    labels, urls = _source_labels(sources)
    text = html.unescape(reply)
    text = text.replace("²", " squared").replace("³", " cubed")
    text = unicodedata.normalize("NFKC", text).replace("−", "-").replace("♯", "#").replace("♭", "b")
    text = re.sub(r"\x1b\[[0-?]*[ -/]*[@-~]", "", text)
    text = "".join(c if c in "\n\t" or not unicodedata.category(c).startswith("C") else " " for c in text)
    code_fragments: list[str] = []
    text = _code_blocks(text, code_fragments)
    text = re.sub(r"`([^`\n]+)`", lambda m: _store_code(m[1], code_fragments), text)
    text = _links(text)
    text = re.sub(r"(?m)^\s{0,3}\[[^\]\n]+\]:\s*https?://\S+\s*$", "", text)
    text = re.sub(r"\bSources?\s*:\s*(?=\[(?:KB|WEB)?\d)", "", text, flags=re.I)
    text = _CITATION.sub(lambda m: _citation(m, labels), text)
    text = _URL.sub(lambda m: ", source " + urls.get(m[0].rstrip(".,;"), "web link") + (m[0][-1] if m[0][-1] in ".,;" else ""), text)
    text = _tables(text)
    lines = []
    for line in text.splitlines():
        if re.fullmatch(r"\s*(?:[-*_]\s*){3,}|\s*=+\s*", line):
            continue
        line = re.sub(r"^\s{0,3}#{1,6}\s+", "", line)
        line = re.sub(r"^\s*>\s?", "", line)
        line = re.sub(r"^\s*[-+*]\s+", "", line)
        line = re.sub(r"^\s*(\d+)[.)]\s+", r"Item \1. ", line)
        # Balanced presentation emphasis is removed; unmatched syntax is spoken.
        for pattern in (r"(?<!\w)\*\*\*(.+?)\*\*\*(?!\w)", r"(?<!\w)\*\*(.+?)\*\*(?!\w)", r"(?<!\w)\*(\S(?:.*?\S)?)\*(?!\w)", r"(?<!\w)__(.+?)__(?!\w)", r"(?<!\w)_(.+?)_(?!\w)"):
            line = re.sub(pattern, r"\1", line)
        line = line.strip()
        if line:
            lines.append(line + ("." if line[-1] not in ".!?;:," else ""))
    text = " ".join(lines)
    text = re.sub(r"(?<![^\W\d_])π(?![^\W\d_])", " pi ", text)
    text = text.replace("μs", " microseconds")
    text = _music_and_numbers(text)
    for index, literal in enumerate(code_fragments):
        text = text.replace("\ue000RoroSpeechCode" + str(index) + "Token\ue001", literal)
    for char in text:
        if unicodedata.category(char).startswith("L") and "LATIN" not in unicodedata.name(char, ""):
            raise SpeechPreparationError("unsupported_language")
    for symbol, word in _LITERAL.items():
        text = text.replace(symbol, word)
    text = text.replace("&", " and ").replace("—", ", ").replace("–", ", ")
    text = re.sub(r"\s+", " ", text).strip()
    text = re.sub(r"\s+([,.;!?])", r"\1", text)
    text = re.sub(r"^,\s*", "", text)
    if not re.search(r"\w", text):
        raise SpeechPreparationError("speech_empty")
    if len(text) > MAX_SPEECH_TEXT_CHARS:
        raise SpeechPreparationError("speech_input_too_long")
    chunks = _chunk(text)
    if not chunks or " ".join(chunks) != text or any(len(c) > MAX_SPEECH_CHUNK_CHARS for c in chunks):
        raise SpeechPreparationError("speech_invalid_input")
    return SpeechDocument(text=text, chunks=chunks)
