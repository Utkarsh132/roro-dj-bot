"""Bounded lookup-action polarity, using the existing instruction boundaries.

This is not a factual verifier. Prohibiting a lookup does not establish an
answer, and cannot remove a separate positive request for current information.
"""
from dataclasses import dataclass
import re

from app.services.response_contract import instruction_text, scoped_request


FRESH = re.compile(r"\b(latest|newest|recent\w*|news|today|tonight|current|this week|this month|this year|"
                   r"price|pricing|cost|buy|availability|tour|lineup|line-up|trending|charts?|update|version|"
                   r"available|out yet|upcoming|next release|working on|new project|2025|2026|2027)\b", re.I)
EXPLICIT_SEARCH = re.compile(r"\b(search|look up|lookup|google|browse|online|web|internet)\b", re.I)
_RESUME_LOOKUP = re.compile(r"\b(?:search|look\s+up|lookup|google|browse|use\s+(?:the\s+)?(?:web|internet)|go\s+online)\b", re.I)
DESTINATIONS = re.compile(r"https?://\S+|\b[\w.+-]+@[\w.-]+\.[a-zA-Z]{2,}\b|(?:/Users/|/home/|file://|[A-Z]:\\)\S+")
_REFERENCE_MODIFIER = r"(?:relevant|supporting|reliable|official|primary|credible|verified|existing|known|already)"
_REFERENCE_AVAILABILITY = re.compile(
    r"(?P<prefix>\b(?:cite|use|include|provide|give)\s+(?:(?:me|us)\s+)?"
    r"(?:(?:an?|the|any|some|one|two|three)\s+)?(?:" + _REFERENCE_MODIFIER + r"\s+){0,3})"
    r"(?P<availability>available)(?=\s+(?:" + _REFERENCE_MODIFIER + r"\s+){0,3}"
    r"(?:sources?|references?|citations?|evidence|documentation|manuals?)\b)", re.I)
_ACTION = (r"(?:(?:(?:web|internet|online)\s+)?(?:search(?:es|ing)?|lookups?|look(?:ing)?\s+up|googl(?:e|ing)|brows(?:e|ing))|"
           r"(?:use|using)\s+(?:the\s+)?(?:web|internet)|(?:go|going)\s+online|(?:web|internet)(?:\s+access)?)")
_NEGATIVE = re.compile(
    r"\b(?:do\s+not|don['’]t|never|avoid|skip|without|no(?:\s+need\s+to)?)\s+"
    r"(?:(?:please|any|a|an|the|need|to|doing|running|performing)\s+){0,3}" + _ACTION + r"\b|"
    r"\b(?:(?:web|internet|online)\s+)?(?:search|lookup)\s+(?:is\s+)?(?:not\s+(?:needed|necessary)|unnecessary)\b", re.I)
_BOUNDARY = re.compile(
    r"[!?;\n]|(?<!\d)\.(?!\d)|"
    r"(?:[,:]\s*|\b(?:but|instead|however|then|and)\s+)(?=(?:please\s+)?"
    r"(?:(?:(?:do\s+not|don['’]t|never|avoid|skip)\s+)?(?:search|look\s+up|lookup|google|browse|use\s+the\s+web)|"
    r"(?:what|which|who|when|where)\s+(?:is|are|was|were)|how\s+much|tell\s+me|give\s+me|"
    r"explain|describe|summari[sz]e|read|report|list|show)\b)", re.I)
_GENERIC_TAIL = re.compile(
    r"\s*(?:(?:the|a|any|web|internet|online|search(?:es|ing)?|lookup|please|now|again|here|at|all|"
    r"is|are|needed|necessary|for|this|question|task|answer|anything)\b\s*)*[, :\-]*\s*$", re.I)


@dataclass(frozen=True)
class LookupClause:
    raw: str
    instruction: str
    blanket_prohibition: bool = False


def lookup_clauses(message: str) -> tuple[LookupClause, ...]:
    raw = scoped_request(message)
    masked = instruction_text(message, preserve_offsets=True)
    # Destinations are data too. In particular their dots/paths must not create
    # new clauses or lookup instructions before the existing query sanitizer.
    masked = DESTINATIONS.sub(lambda match: " " * len(match.group()), masked)
    # Requesting an available reference for an explanation is not a question
    # about current product availability. Mask only this adjective in an
    # explicit reference request; independent freshness/search terms survive.
    # Keep offsets aligned with raw text for scoped public-query extraction.
    masked = _REFERENCE_AVAILABILITY.sub(
        lambda match: match.group("prefix") + " " * len(match.group("availability")), masked)
    clauses = []
    start = 0
    for boundary in [*_BOUNDARY.finditer(masked), None]:
        end = boundary.start() if boundary else len(masked)
        text, view = raw[start:end], masked[start:end]
        negative = _NEGATIVE.search(view)
        blanket = False
        if negative:
            blanket = bool(_GENERIC_TAIL.fullmatch(view[negative.end():]))
            # The prohibited action and its operand end at this clause boundary.
            # Independent positive clauses, including factual questions, survive.
            text, view = text[:negative.start()], view[:negative.start()]
        clauses.append(LookupClause(text, view, blanket))
        start = boundary.end() if boundary else len(masked)
    return tuple(clauses)


def positive_lookup_text(message: str) -> str:
    return "\n".join(clause.instruction for clause in lookup_clauses(message))


def permitted_lookup_clauses(message: str) -> tuple[LookupClause, ...]:
    clauses = lookup_clauses(message)
    last_ban = max((index for index, clause in enumerate(clauses) if clause.blanket_prohibition), default=-1)
    # A later explicit lookup can resume permission for its own subject. An
    # independent current-fact question alone does not override "don't browse".
    return tuple(clause for index, clause in enumerate(clauses)
                 if last_ban < 0 or index > last_ban and _RESUME_LOOKUP.search(clause.instruction))


def lookup_allowed(message: str) -> bool:
    clauses = lookup_clauses(message)
    return not any(clause.blanket_prohibition for clause in clauses) or bool(permitted_lookup_clauses(message))
