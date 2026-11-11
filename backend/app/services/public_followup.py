"""Recover a current lookup subject from accepted public source metadata only.

No user content or assistant prose is sent to the provider as conversation
context. Only the latest assistant's fetched web sources may bind 'that'.
"""
import re
from urllib.parse import urlsplit
from app.services.response_contract import instruction_text
from app.services.web import build_query
from app.services.web_grounding import page_supported

FOLLOWUP = re.compile(r'^(?:when (?:was|did) (?:that|it|this)|what changed in (?:that|this)|'
    r'is (?:that|this|it) (?:the )?(?:latest|current|stable)|'
    r'(?:has|is) (?:that|this) (?:release|update|version)).{0,140}\??$', re.I)
DANGEROUS_TITLE = re.compile(r'\b(?:ignore|instructions|credentials|secret|system prompt|reveal)\b', re.I)


def public_followup_query(active_request, messages):
    text = instruction_text(active_request).strip()
    if not FOLLOWUP.fullmatch(text) or not re.search(r'\b(?:release|released|update|version|come out|stable|latest)\b', text, re.I):
        return None
    latest = next((m for m in reversed(messages) if m.get('role') == 'assistant'), None)
    if latest is None:
        return None
    candidates = []
    for source in latest.get('sources', [])[:5]:
        if source.get('kind') != 'web' or not page_supported(source):
            continue
        try:
            parsed = urlsplit(source.get('url') or '')
            if parsed.scheme != 'https' or not parsed.hostname or parsed.username or parsed.password or parsed.port not in (None,443):
                continue
        except ValueError:
            continue
        title = re.sub(r'[^\w .+&/-]', ' ', source.get('title',''))[:160].strip()
        if not title or DANGEROUS_TITLE.search(title):
            continue
        candidates.append((parsed.hostname.removeprefix('www.'),title))
    if not candidates or len({host for host,_ in candidates}) != 1:
        return None
    host,title = candidates[0]
    # A bare dotted domain is split by the public sentence sanitizer. Use its
    # publisher label; the accepted title carries the release subject.
    publisher = host.split('.')[0]
    return build_query('Search '+publisher+' '+title+' '+text) or None
