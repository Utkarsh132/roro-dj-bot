"""Bounded public-artist catalogue reads, never model-invented discographies.

MusicBrainz release groups distinguish albums, EPs, singles and secondary
types. A completed pagination proves coverage of this catalogue, not every
release in existence. Source metadata makes that boundary visible.
"""
from collections import OrderedDict
import asyncio
import copy
from dataclasses import dataclass, field
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
import hashlib
import json
import logging
import re
import threading
import time
import unicodedata
from uuid import UUID

import httpx

API = "https://musicbrainz.org/ws/2/"
USER_AGENT = "RORO-DJ-LocalCatalogue/0.1 (local development; non-commercial evaluation)"
MAX_BYTES = 512 * 1024
MAX_PAGES = 4
PAGE_SIZE = 100
MAX_DISPLAY = 80
CACHE_SECONDS = 600
MAX_RETRY_WAIT = 2
TRANSIENT_STATUSES = {429, 502, 503, 504}
logger = logging.getLogger(__name__)
_cache = OrderedDict()
_state_lock = threading.Lock()
_next_call = 0.0


@dataclass
class CatalogueResult:
    status: str
    artist: str = ""
    artist_id: str = ""
    groups: list[dict] = field(default_factory=list)
    expected: int = 0
    complete: bool = False
    checked_at: str = ""
    choices: list[str] = field(default_factory=list)
    cached: bool = False


def _text(value, limit=180):
    if not isinstance(value, str):
        raise ValueError("Invalid catalogue text")
    result = re.sub(r"[\x00-\x1f\x7f]", " ", value)
    result = re.sub(r"\s+", " ", result).strip()
    if not result or len(result) > limit:
        raise ValueError("Invalid catalogue text length")
    return result


def _name(value):
    # Articles, punctuation and accents can distinguish real artists.
    return re.sub(r"\s+", " ", unicodedata.normalize("NFC", value).casefold()).strip()


def _id(value):
    if not isinstance(value, str):
        raise ValueError("Invalid catalogue ID")
    return str(UUID(value))


async def _rate_limit():
    # The public API requires <=1 call/s. No event-loop-bound global lock is
    # retained across requests; cancellation cannot leave a provider slot held.
    global _next_call
    while True:
        with _state_lock:
            now = time.monotonic()
            delay = _next_call - now
            if delay <= 0:
                _next_call = now + 1.05
                return
        await asyncio.sleep(delay)


def _retry_after_seconds(value):
    """Honor short provider waits; refuse retries requiring a longer budget."""
    if value is None:
        return 0
    value = value.strip()
    if len(value) > 128:
        return None
    try:
        if value.isascii() and value.isdigit():
            delay = int(value)
        else:
            until = parsedate_to_datetime(value)
            if until.tzinfo is None:
                until = until.replace(tzinfo=timezone.utc)
            delay = max(0, (until - datetime.now(timezone.utc)).total_seconds())
    except (ValueError, TypeError, OverflowError):
        # An invalid hint never weakens the process-wide request rate limit.
        return 0
    return delay if delay <= MAX_RETRY_WAIT else None


async def _read_json(client, path, params):
    if path not in {"artist/", "release-group"}:
        raise ValueError("Unrecognized catalogue resource")
    for attempt in range(2):
        # Every actual dispatch, including Retry-After: 0, retains >=1.05s
        # process spacing. The enclosing lookup timeout also bounds backoff.
        await _rate_limit()
        async with client.stream("GET", API + path, params=params) as response:
            retry_delay = (_retry_after_seconds(response.headers.get("Retry-After"))
                if not attempt and response.status_code in TRANSIENT_STATUSES else None)
            if retry_delay is None:
                response.raise_for_status()
                data = bytearray()
                async for chunk in response.aiter_bytes():
                    data.extend(chunk)
                    if len(data) > MAX_BYTES:
                        raise ValueError("Catalogue response exceeded budget")
                value = json.loads(data)
                if not isinstance(value, dict):
                    raise ValueError("Malformed catalogue response")
                return value
        # Close the failed response before waiting or opening a retry.
        if retry_delay:
            await asyncio.sleep(retry_delay)


async def _fetch(request, client):
    # The resolver supplies one public artist name, never conversation text.
    artist = _text(request.artist, 100)
    escaped = re.sub(r'([+\-!(){}\[\]^"~*?:\\/])', r'\\\1', artist)
    found = await _read_json(client, "artist/", {"query": f'artist:"{escaped}"', "fmt": "json", "limit": 10})
    rows = found.get("artists")
    if not isinstance(rows, list) or not isinstance(found.get("count"), int):
        raise ValueError("Malformed artist search")
    matches = []
    for row in rows:
        if not isinstance(row, dict) or not isinstance(row.get("name"), str):
            continue
        names = [row["name"]]
        aliases = row.get("aliases", [])
        if isinstance(aliases, list):
            names += [alias["name"] for alias in aliases[:50]
                      if isinstance(alias, dict) and isinstance(alias.get("name"), str)]
        if any(_name(name) == _name(artist) for name in names):
            matches.append(row)
    if len(matches) != 1 or found["count"] > len(rows):
        choices = []
        for row in matches[:3]:
            name = _text(row["name"], 100)
            description = row.get("disambiguation")
            choices.append(name + (" — " + _text(description) if description else ""))
        return CatalogueResult("ambiguous" if matches else "not_found", choices=choices)
    selected = matches[0]
    result = CatalogueResult("success", _text(selected["name"], 100), _id(selected.get("id")),
                             checked_at=datetime.now(timezone.utc).isoformat(timespec="seconds"))
    seen = set()
    offset = 0
    for page in range(MAX_PAGES):
        params = {"artist": result.artist_id, "fmt": "json", "limit": PAGE_SIZE, "offset": offset,
                  "release-group-status": "website-default"}
        if request.scope != "releases":
            params["type"] = "album"
        data = await _read_json(client, "release-group", params)
        groups, count = data.get("release-groups"), data.get("release-group-count")
        if (not isinstance(groups, list) or len(groups) > PAGE_SIZE
                or not isinstance(count, int) or count < 0 or count > 100_000
                or data.get("release-group-offset") != offset):
            raise ValueError("Malformed catalogue page")
        if page == 0:
            result.expected = count
        elif count != result.expected:
            result.status = "partial"
            return result
        for row in groups:
            if not isinstance(row, dict):
                raise ValueError("Malformed release group")
            group_id = _id(row.get("id"))
            if group_id in seen:
                result.status = "partial"
                return result
            seen.add(group_id)
            primary = _text(row.get("primary-type"), 50)
            secondary = row.get("secondary-types")
            if not isinstance(secondary, list) or len(secondary) > 12:
                raise ValueError("Malformed release classification")
            secondary = [_text(item, 50) for item in secondary]
            title = _text(row.get("title"))
            date = row.get("first-release-date") or ""
            if not isinstance(date, str) or date and not re.fullmatch(r"\d{4}(?:-\d{2}(?:-\d{2})?)?", date):
                raise ValueError("Malformed catalogue date")
            result.groups.append({"id": group_id, "title": title, "date": date,
                                  "primary": primary, "secondary": secondary})
        offset += len(groups)
        if offset == result.expected:
            result.complete = True
            return result
        if offset > result.expected or not groups:
            result.status = "partial"
            return result
    result.status = "partial"
    return result


async def lookup_discography(request, settings, *, client=None):
    # Local development may evaluate public metadata. Public commercial use
    # needs an independently reviewed provider agreement; never assume one.
    if settings.env != "development" and not getattr(settings, "musicbrainz_rights_confirmed", False):
        return CatalogueResult("disabled")
    if not request.artist:
        return CatalogueResult("not_found")
    # Both scopes fetch all raw Album groups; studio filtering happens only
    # during rendering. Share that complete, timestamped source snapshot.
    bucket = "releases" if request.scope == "releases" else "albums"
    key = hashlib.sha256((_name(request.artist) + ":" + bucket).encode()).hexdigest()
    with _state_lock:
        cached = _cache.get(key)
        if cached and time.monotonic() - cached[0] < CACHE_SECONDS:
            result = copy.deepcopy(cached[1])
            result.cached = True
            return result
    result = None
    try:
        async with asyncio.timeout(12):
            if client is not None:
                result = await _fetch(request, client)
            else:
                async with httpx.AsyncClient(timeout=5, follow_redirects=False, trust_env=False,
                        headers={"User-Agent": USER_AGENT, "Accept": "application/json"}) as connection:
                    result = await _fetch(request, connection)
    except (httpx.HTTPError, ValueError, TypeError, KeyError, TimeoutError, json.JSONDecodeError) as exc:
        # Exception strings/tracebacks may contain query URLs or source text.
        # Log classification only, never the artist, request or response body.
        logger.warning("music_catalogue.lookup_failed", extra={"error_type": type(exc).__name__,
            "status": exc.response.status_code if isinstance(exc, httpx.HTTPStatusError) else None})
        return CatalogueResult("unavailable")
    if result.complete:
        with _state_lock:
            _cache[key] = (time.monotonic(), copy.deepcopy(result))
            _cache.move_to_end(key)
            while len(_cache) > 64:
                _cache.popitem(last=False)
    return result


def _category(group):
    secondary = group["secondary"]
    if secondary:
        return " / ".join(secondary)
    return {"Album": "Studio albums", "EP": "EPs", "Single": "Singles"}.get(group["primary"], group["primary"])


def render_discography(request, result):
    """Render source rows directly; prose generation cannot omit or invent them."""
    if result.status == "disabled":
        return "The music catalogue connection is not enabled here, so I can’t verify a complete album list.", []
    if result.status == "ambiguous":
        labels = "; ".join(result.choices)
        return f"Which artist do you mean{': ' + labels if labels else ''}?", []
    if result.status == "not_found":
        return "I couldn’t identify that artist confidently in the music catalogue. What is the artist’s full name?", []
    if result.status == "unavailable":
        return "I couldn’t check the music catalogue right now, so I can’t verify a complete list. Please try again.", []
    rows = result.groups
    if request.scope == "studio":
        rows = [row for row in rows if row["primary"] == "Album" and not row["secondary"]]
    elif request.scope == "albums":
        rows = [row for row in rows if row["primary"] == "Album"]
    rows = sorted(rows, key=lambda row: (row["date"] or "9999", row["title"].casefold(), row["id"]))
    limited = len(rows) > MAX_DISPLAY
    scope = "Studio albums" if request.scope == "studio" else "Album release groups" if request.scope == "albums" else "Release groups"
    lines = [f"{scope} for {result.artist}, listed by MusicBrainz. [1]"]
    if not result.complete:
        lines.append(f"Partial catalogue: checked {len(result.groups)} of {result.expected} release groups; this list is incomplete.")
    if limited:
        lines.append(f"Showing the first {MAX_DISPLAY} of {len(rows)} matching release groups; this displayed list is incomplete.")
    grouped = OrderedDict()
    for row in rows[:MAX_DISPLAY]:
        category = _category(row)
        if row["date"] and row["date"] > datetime.now(timezone.utc).date().isoformat():
            category = "Upcoming / announced — " + category
        grouped.setdefault(category, []).append(row)
    for category, items in grouped.items():
        if request.scope != "studio" or category.startswith("Upcoming"):
            lines.append(category + ":")
        for row in items:
            year = row["date"][:4]
            lines.append(f"- {row['title']}" + (f" ({year})" if year else " (year unavailable)"))
    if not rows:
        lines.append("No matching releases were found in this catalogue; that does not establish that none exist.")
    if request.scope == "albums":
        lines.append("EPs and singles are separate release types and are not included here.")
    elif request.scope == "studio":
        lines.append("Compilations, live albums, mixtapes and EPs are separate categories.")
    source_params = {"artist": result.artist_id, "fmt": "json", "limit": PAGE_SIZE, "offset": 0,
                     "release-group-status": "website-default"}
    if request.scope != "releases":
        source_params["type"] = "album"
    source = {"title": f"{result.artist} release groups — MusicBrainz",
              "url": API + "release-group?" + str(httpx.QueryParams(source_params)),
              "publisher": "MusicBrainz", "provider": "musicbrainz", "marker": "[1]",
              "source_kind": "music_catalogue", "page_status": "fetched",
              "retrieved_at": result.checked_at, "page_checked_at": result.checked_at,
              "verification_status": "catalogue_complete" if result.complete else "catalogue_partial",
              "page_excerpt": json.dumps({"artist": result.artist, "release-group-count": result.expected,
                    "release-groups": result.groups[:MAX_DISPLAY]}, ensure_ascii=False)[:6000],
              "provenance": {"artist_id": result.artist_id, "catalogue_groups": result.expected,
                             "groups_read": len(result.groups), "pagination_complete": result.complete,
                             "display_complete": result.complete and not limited, "cache_hit": result.cached,
                             "scope": request.scope, "method": "paginated MusicBrainz API browse",
                             "public_catalogue_url": f"https://musicbrainz.org/artist/{result.artist_id}/release-groups",
                             "excluded_statuses": ["promotional-only", "bootleg-only", "pseudo-release-only"]}}
    return "\n\n".join(lines[:1]) + "\n\n" + "\n".join(lines[1:]), [source]
