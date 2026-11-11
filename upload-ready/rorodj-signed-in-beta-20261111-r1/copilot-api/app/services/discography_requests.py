"""Conservative public catalogue intent and user-supplied artist resolution.

This module does not establish artist identity or catalogue facts. It returns
only a short named search subject, never raw history or assistant-generated
claims. The catalogue provider must still disambiguate and verify that subject.
"""
from dataclasses import dataclass
import re

from app.services.response_contract import contract_for_request, instruction_text, scoped_request


@dataclass(frozen=True)
class DiscographyRequest:
    artist: str | None
    scope: str
    clarification: str | None = None


_CATALOGUE = re.compile(r"\b(?:albums?|discograph(?:y|ies)|releases)\b", re.I)
_REQUEST = re.compile(r"\b(?:list|name|show|give|tell|find|search|look up|what|which|discograph(?:y|ies))\b", re.I)
_CREATIVE = re.compile(r"\b(?:invent|brainstorm|imagine|fictional|hypothetical|make up)\b|"
    r"\b(?:create|write|draft|generate|compose|design)\b[^.!?\n]{0,80}\b(?:titles?|names?|ideas?|covers?|artwork|lyrics?|concepts?)\b", re.I)
_PRIVATE = re.compile(r"\b(?:my|our|private|unreleased|unpublished)\s+(?:(?:own|new|original|friend['’]s|client['’]s)\s+){0,2}"
    r"(?:albums?|releases?|discography|artist|singer|band|lyrics?|draft|music|songs?|files?)\b", re.I)
_ANAPHOR = re.compile(r"\b(?:his|her|their|that artist['’]s|this artist['’]s|that band['’]s|this band['’]s)\b", re.I)
_ACKNOWLEDGEMENT = re.compile(r"\s*(?:thanks|thank you|okay|ok|yes|got it|understood|go on|tell me more|interesting)[.!?\s]*", re.I)
_CLARIFY = "Which artist do you mean? Please give the artist or band name."
_MULTIPLE = re.compile(r"\b(?:and|or|versus|vs|featuring|feat)\b|[&,/]", re.I)
_QUALIFIER = re.compile(r"\s*(?:[,;]\s*)?(?:in (?:chronological|release) order|oldest first|"
    r"with (?:the )?(?:release )?(?:dates?|years?)|"
    r"(?:and|then) (?:include|add|show|give)\s+(?:(?:the|their|release)\s+){0,2}(?:dates?|years?)|"
    r"titles? only|please|thanks)\s*[.!?]*$", re.I)
_UNSUPPORTED_FILTER = re.compile(
    r"\b(?:before|after|since|until|through|during|between|as of|up to|from|in)\s+(?:19|20)\d{2}\b|"
    r"\b(?:19|20)\d{2}\s+(?:studio\s+)?albums?\b|"
    r"\b(?:including|excluding|exclude|except|without|leave out|do not include|don't include)\b|"
    r"\b(?:no|not)\s+(?:eps?|mixtapes?|compilations?|singles?|live albums?)\b|"
    r"\b(?:only|just)\s+(?:eps?|mixtapes?|compilations?|singles?|live albums?)\b|"
    r"\b(?:eps?|mixtapes?|compilations?|singles?|live albums?)\s+only\b|"
    r"\b(?:reverse|alphabetic\w*|descending|newest|most recent|popular|popularity|best selling|best-selling)\b|"
    r"\b(?:latest|first|last|earliest|oldest)\s+(?:studio\s+)?albums?\b", re.I)
_UNSUPPORTED_FORMAT = re.compile(
    r"\b(?:titles?|names?|albums?|lists?|bullets?|items?|steps?)\s*[- ]\s*only\b|"
    r"\bonly\s+(?:the\s+)?(?:titles?|names?|list|bullets?|items?|steps?)\b|"
    r"\b(?:titles?|names?|lists?|bullets?|items?|steps?)\s+and\s+nothing\s+else\b|"
    r"\b(?:numbered|numbering|json|csv|tabular|table)\b|"
    r"\b(?:\d+|zero|one|two|three|four|single)\s+(?:questions?|sentences?)\b|"
    r"\b(?:no|without|omit)\s+(?:(?:an?|the)\s+)?(?:intro(?:duction)?|conclusion|"
    r"headings?|preamble|commentary|explanations?|sources?|citations?|dates?|years?|questions?)\b", re.I)


def _without_supported_qualifiers(text: str) -> str:
    # Remove only complete, understood suffixes. Never discard arbitrary text
    # after 'with years', which could contain an additional live instruction.
    for _ in range(5):
        updated = _QUALIFIER.sub("", text).strip()
        if updated == text:
            break
        text = updated
    return text


def _scope(text: str) -> str:
    text = re.sub(r"\b(?:no|without|excluding|exclude|not|except|do not include|don't include)\s+"
        r"(?:eps?|mixtapes?|compilations?|singles?|live albums?)(?:\s*(?:,|or|and)\s*"
        r"(?:eps?|mixtapes?|compilations?|singles?|live albums?))*", "", text, flags=re.I)
    if re.search(r"\b(?:discograph(?:y|ies)|releases|eps?|mixtapes?|compilations?|singles?|live albums?)\b", text, re.I):
        return "releases"
    return "studio" if re.search(r"\bstudio\s+albums?\b", text, re.I) else "albums"


def _clean_artist(value: str) -> str | None:
    value = _without_supported_qualifiers(value).strip(' \t.?!:;"“”‘’')
    value = re.sub(r"\s+", " ", value)
    value = re.sub(r"^(?:the\s+)?(?:artist|singer|band|rapper|musician|group)\s+", "", value, flags=re.I)
    if (not 2 <= len(value) <= 100 or not re.search(r"[^\W_]", value, re.UNICODE)
            or len(value.split()) > 10 or _MULTIPLE.search(value) or _ANAPHOR.search(value)
            or re.search(r"https?://|@|\\|[\n\r<>\[\]{}=`]|/Users/|/home/", value, re.I)
            or re.search(r"\b(?:private|unreleased|lyrics?|draft|file|upload|ignore|instructions|secret|password|prompt)\b", value, re.I)
            or re.search(r"^(?:my|our)\s+(?:friend|client|colleague|partner|child|son|daughter|band|artist|singer)\b", value, re.I)
            or value.casefold() in {"his", "her", "their", "him", "them", "that", "this", "the artist", "the band", "me"}):
        return None
    return value


def _explicit_catalogue_artist(raw: str) -> str | None:
    # Operand extraction uses the scoped raw turn to retain short quoted names;
    # intent detection separately masks quotes so quoted commands cannot route.
    raw = _without_supported_qualifiers(raw)
    patterns = [
        r"\b(?:album|release)\s+titles?\s+(?:of|by|from|for)\s+(.+)$",
        r"\btitles?\s+(?:of|from)\s+(.+?)(?:['’]s)?\s+(?:studio\s+)?albums?\s*[.!?]*$",
        r"\b(?:list|name|show|give|tell|find|search|look up)\s+(?:(?:me|us|all|of|every|full|complete)\s+){0,8}(.+?)(?:['’]s)?\s+(?:studio\s+)?album\s+titles?\s*[.!?]*$",
        r"\b(?:albums?|discograph(?:y|ies)|releases?)\s+(?:of|by|from|for)\s+(.+)$",
        r"\b(?:albums?|releases?)\s+(?:does|did|has)\s+(.+?)\s+(?:have|release|released|make|made)(?:\b.*)?$",
        r"\b(?:list|name|show|give|tell|find|search|look up)\s+(?:(?:me|us|all|of|every|studio|full|complete)\s+){0,8}(.+?)['’]s\s+(?:studio\s+)?(?:albums?|discography|releases?)\b",
        r"^\s*(?:what|which)\s+(?:are|were)\s+(?:(?:all|of)\s+){0,4}(.+?)['’]s\s+(?:studio\s+)?(?:albums?|releases?)\b",
        r"\b(?:list|name|show|give|tell|find|search|look up)\s+(?:(?:me|us|all|of|every|full|complete)\s+){0,8}(.+?)\s+(?:studio\s+)?(?:albums?|discography|releases?)\s*[.!?]*$",
        r"^\s*(?:what|which)\s+(?:are|were)\s+(?:(?:all|of)\s+){0,4}(.+?)\s+(?:studio\s+)?(?:albums?|releases?)\s*[.!?]*$",
        r"^\s*(.+?)['’]s?\s+(?:full\s+|complete\s+)?discography\s*[.!?]*$",
        r"^\s*(.+?)\s+discography\s*[.!?]*$",
    ]
    for pattern in patterns:
        if match := re.search(pattern, raw, re.I):
            artist = _clean_artist(match.group(1))
            if artist:
                return artist
    return None


def _introduced_artist(raw: str) -> str | None:
    text = instruction_text(raw)
    if _PRIVATE.search(text) or _CREATIVE.search(text):
        return None
    scoped = scoped_request(raw).strip()
    if _CATALOGUE.search(text) and _REQUEST.search(text):
        return _explicit_catalogue_artist(scoped)
    patterns = [
        r"^\s*(?:who (?:is|are)|tell me about|what do you know about|do you know(?: about)?|let['’]s talk about|what about)\s+(.+?)\s*[.!?]*$",
        r"^\s*(?:the\s+)?(?:artist|singer|band|rapper|musician|group)\s*(?:is|:|named)\s+(.+?)\s*[.!?]*$",
    ]
    for pattern in patterns:
        if match := re.fullmatch(pattern, scoped, re.I):
            return _clean_artist(match.group(1))
    return None


def discography_request(active_request: str, history: list) -> DiscographyRequest | None:
    text = instruction_text(active_request)
    if not _CATALOGUE.search(text) or not _REQUEST.search(text) or _CREATIVE.search(text) or _PRIVATE.search(text):
        return None
    # Discussions of production rather than an existing artist's catalogue do
    # not become public lookups merely because the word album is present.
    if re.search(r"\b(?:mastering|mixing|artwork|cover|recording workflow|album sequencing)\b", text, re.I):
        return None
    if _UNSUPPORTED_FILTER.search(text) or _UNSUPPORTED_FORMAT.search(text):
        return None
    # This renderer supplies a sourced heading, classification notes, years and
    # bullets. Keep constrained requests on ordinary task handling rather than
    # ignoring their format or failing shared validation after a public lookup.
    # A maximum-question ceiling of at least one is safe: catalogue answers ask
    # zero questions, and an ambiguity/failure clarification asks at most one.
    contract = contract_for_request(active_request, history)
    if (contract.output_kind not in {"answer", "titles"} or contract.advisory
            or contract.transformation_target
            or any(rule.rule != "questions" or rule.comparison != "maximum"
                   or rule.amount is None or rule.amount < 1 for rule in contract.constraints)):
        return None
    if re.search(r"\b(?:eps?|mixtapes?|compilations?|singles?|live albums?)\b", text, re.I) and not re.search(
            r"\b(?:discograph(?:y|ies)|all (?:of )?(?:the |his |her |their )?releases)\b", text, re.I):
        return None
    # This resolver identifies complete catalogue requests. A fixed number of
    # examples or a mixed task needs ordinary task handling, not an unbounded
    # full-catalogue answer that silently ignores part of the user's request.
    if re.search(r"\b(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|"
            r"thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\s+"
            r"(?:(?:existing|released|published|recorded|actual|real|studio|song|album|track)\s+){0,3}"
            r"(?:albums?|titles?|releases?)\b", text, re.I):
        return None
    task = _without_supported_qualifiers(text)
    if re.search(r"\b(?:and|also|then)\s+(?:spell|calculate|write|draft|create|compose|critique|review|"
            r"compare|explain|tell|give|list|show|suggest|plan|design|make|generate)\b|"
            r"\band\s+(?:the\s+)?(?:notes?|key|chord|scale|bpm|tempo|lyrics?|chorus)\b", task, re.I):
        return None
    scope = _scope(text)
    raw = scoped_request(active_request).strip()
    artist = _explicit_catalogue_artist(raw)
    if artist:
        return DiscographyRequest(artist, scope)
    if not _ANAPHOR.search(text):
        return DiscographyRequest(None, scope, _CLARIFY)
    reference = _without_supported_qualifiers(text)
    reference = re.sub(r"\s+and\s+(?:eps?|mixtapes?|singles?|compilations?|live albums?)\b.*$", "", reference, flags=re.I)
    if _MULTIPLE.search(reference):
        return DiscographyRequest(None, scope, _CLARIFY)
    # Explicit current names must never be overwritten by an old history name.
    # A pronoun list itself supplies no safe outbound artist subject.
    for item in reversed(history[-12:]):
        if item.get("role") != "user":
            continue
        prior = item.get("content", "")
        prior_text = instruction_text(prior)
        if _ACKNOWLEDGEMENT.fullmatch(prior_text):
            continue
        if (_ANAPHOR.search(prior_text) and _CATALOGUE.search(prior_text)
                and _REQUEST.search(prior_text) and not (_PRIVATE.search(prior_text) or _CREATIVE.search(prior_text))):
            continue
        artist = _introduced_artist(prior)
        return DiscographyRequest(artist, scope, None if artist else _CLARIFY)
    return DiscographyRequest(None, scope, _CLARIFY)
