"""Bounded citation/claim checks, not a general semantic entailment judge.

Search snippets discover pages. Only fetched page text can support an accepted
live claim; publisher identity and publication metadata have narrower meanings.
"""
import re
from datetime import datetime
from urllib.parse import urlsplit

from app.services.response_contract import Violation


def citation_markers(text):
    groups = re.findall(r"\[([^\[\]\n]{1,100})\]", text)
    return {f"[{m}]" for group in groups
            for m in re.findall(r"\b(?:KB)?[1-9]\d*\b", group)}


def page_supported(source):
    return bool(source.get("page_status") == "fetched" and source.get("page_checked_at")
                and source.get("page_excerpt"))


def _negated_claim(prefix):
    return bool(re.search(r"\b(?:does not|doesn.t|cannot|can.t|could not|couldn.t|not)\s+"
        r"(?:announce|claim|verify|establish|confirm|support|state|mention)(?:\s+(?:that|the|a|version))?\s*$", prefix, re.I))


def _date_label(value):
    for fmt in ("%Y-%m-%d", "%B %d, %Y", "%b %d, %Y", "%d %B %Y", "%d %b %Y"):
        try:
            return datetime.strptime(value.strip(), fmt).date().isoformat()
        except ValueError:
            pass
    return None


def validate_web_answer(text, sources, required=False, knowledge_sources=()):
    """Check cited provenance plus narrow version/date/beta assertions.

    Unrelated numbers, subjective suggestions and musical quality remain outside
    this checker. It does not label lexical overlap as proof of all claims.
    """
    if not required:
        return ()
    violations = []
    known = {s.get("marker", f"[{i}]"): s for i, s in enumerate(sources, 1)}
    kb_markers = {s.get("marker") for s in knowledge_sources}
    for marker in citation_markers(text):
        if marker.startswith("[KB") and marker not in kb_markers:
            violations.append(Violation("web_citation", "supplied knowledge marker", marker))
    cited = {m for m in citation_markers(text) if not m.startswith("[KB")}
    for marker in sorted(cited):
        if marker not in known:
            violations.append(Violation("web_citation", "supplied source marker", marker))
        elif not page_supported(known[marker]):
            violations.append(Violation("web_page_evidence", "fetched underlying page", marker))
    if not cited and sources:
        violations.append(Violation("web_citation", "cite the supporting page", "no web citation"))
    urls = re.findall(r"https?://[^\s<>\])]+", text)
    allowed = {s.get("url") for s in sources if page_supported(s)}
    for url in urls:
        if url.rstrip(".,;") not in allowed:
            violations.append(Violation("web_url", "supplied page URL", "unrecognized URL"))
    # A citation following a sentence can support that complete paragraph. Keep
    # limits small; generic quotation does not become an instruction to this code.
    for paragraph in re.split(r"\n\s*\n", text[:16000]):
        markers = citation_markers(paragraph)
        selected = [known[m] for m in markers if m in known and page_supported(known[m])]
        evidence = " ".join(s.get("page_excerpt", "") for s in selected)
        if not selected:
            if re.search(r"\b(?:announced|released|currently available|stable release|costs|priced at|latest version)\b", paragraph, re.I):
                if not re.search(r"\b(?:could(?:n.t| not)|cannot|can.t|unable|unverified|not verified|not establish)\b", paragraph, re.I):
                    violations.append(Violation("web_claim_citation", "page citation for current claim", "uncited current assertion"))
            continue
        for match in re.finditer(r"\b(?:version|Live|Logic Pro|Cubase|FL Studio)\s+(\d+(?:\.\d+){1,3})\b", paragraph, re.I):
            if _negated_claim(paragraph[max(0, match.start()-70):match.start()]):
                continue
            version = match.group(1)
            if not re.search(r"(?<![\d.])" + re.escape(version) + r"(?![\d.])", evidence):
                violations.append(Violation("web_version", "version present in cited page evidence", version))
        for match in re.finditer(r"\b(?:published|publication date(?: is)?|posted)\s*:?\s+(?:on\s+)?"
                r"(\d{4}-\d{2}-\d{2}|[A-Z][a-z]+ \d{1,2}, \d{4}|\d{1,2} [A-Z][a-z]+ \d{4})", paragraph, re.I):
            if _negated_claim(paragraph[max(0, match.start()-70):match.start()]):
                continue
            if _date_label(match.group(1)) not in {(s.get("published_at") or "")[:10] for s in selected}:
                violations.append(Violation("web_publication_date", "verified publication date", match.group(1)))
        beta_only = (re.search(r"\b(?:beta|preview|early access)\b", evidence, re.I)
                     and not re.search(r"\b(?:stable release|general availability|out of beta)\b", evidence, re.I))
        if beta_only:
            for match in re.finditer(r"\b(?:stable release|generally available|out of beta)\b", paragraph, re.I):
                prefix = paragraph[max(0, match.start()-70):match.start()]
                negated = bool(re.search(r"\b(?:not|isn.t|wasn.t|aren.t)\s+(?:a\s+|the\s+)?$", prefix, re.I)) or _negated_claim(prefix)
                suffix = paragraph[match.end():match.end()+90]
                qualified = bool(re.match(r"\s+(?:availability\s+)?(?:is|remains|was)\s+(?:unverified|not (?:verified|established|confirmed)|unknown)\b", suffix, re.I))
                if negated or qualified:
                    continue
                violations.append(Violation("web_release_status", "beta/preview scope", "promoted to stable"))
    return tuple(violations)


def evidence_limitation(has_tools=False):
    suffix = " The computed music facts remain available." if has_tools else ""
    return "I couldn’t verify the requested current information from supporting pages. Please try again or share a public publisher link." + suffix


def safe_source_url(url):
    try:
        p = urlsplit(url)
        return p.scheme == "https" and bool(p.hostname) and not p.username and not p.password and p.port in (None, 443)
    except ValueError:
        return False
