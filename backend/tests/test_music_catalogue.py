"""Offline catalogue fixtures; network access is tested separately and labelled."""
import asyncio
import copy
from datetime import datetime, timedelta, timezone
from email.utils import format_datetime
import json
from unittest.mock import AsyncMock
from uuid import UUID
import httpx
import pytest
from app.config import Settings
from app.services import music_catalogue as music
from app.services.discography_requests import DiscographyRequest

ARTIST_ID = str(UUID(int=1))
NAMES = ["Kiss Land", "Beauty Behind the Madness", "Starboy", "After Hours", "Dawn FM", "Hurry Up Tomorrow"]

def group(index, title=None, secondary=None, primary="Album", date="2020-01-01"):
    return {"id": str(UUID(int=index + 10)), "title": title or f"Album {index}",
            "primary-type": primary, "secondary-types": secondary or [], "first-release-date": date}

def artist(name="The Weeknd", identity=ARTIST_ID):
    return {"id": identity, "name": name, "score": 100}

@pytest.fixture(autouse=True)
def clean_cache(monkeypatch):
    music._cache.clear()
    music._next_call = 0
    monkeypatch.setattr(music, "_rate_limit", AsyncMock())
    yield
    music._cache.clear()
    music._next_call = 0

async def lookup(groups, *, request=None, search=None, transform=None, settings=None):
    calls = []
    def respond(http_request):
        calls.append(http_request)
        if http_request.url.path.endswith("artist/"):
            return httpx.Response(200, json=search or {"count": 1, "artists": [artist()]})
        offset = int(http_request.url.params["offset"])
        data = {"release-group-count": len(groups), "release-group-offset": offset,
                "release-groups": copy.deepcopy(groups[offset:offset + 100])}
        if transform: data = transform(data, offset)
        return httpx.Response(200, json=data)
    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        result = await music.lookup_discography(request or DiscographyRequest("The Weeknd", "studio"),
            settings or Settings(_env_file=None, env="development"), client=client)
    return result, calls

@pytest.mark.asyncio
async def test_screenshot_missing_albums_are_present_from_source_rows():
    request = DiscographyRequest("The Weeknd", "studio")
    result, calls = await lookup([group(i, title) for i, title in enumerate(NAMES)], request=request)
    reply, sources = music.render_discography(request, result)
    assert result.complete and result.status == "success"
    assert all(reply.count(name) == 1 for name in NAMES)
    assert "MusicBrainz" in reply and sources[0]["provenance"]["display_complete"]
    assert sources[0]["url"] == str(calls[1].url)
    assert json.loads(sources[0]["page_excerpt"])["release-groups"][1]["title"] == NAMES[1]

@pytest.mark.asyncio
async def test_all_albums_are_classified_without_silently_meaning_studio():
    request = DiscographyRequest("The Weeknd", "albums")
    result, _ = await lookup([group(0, "Studio"), group(1, "Compilation", ["Compilation"]),
                             group(2, "Live", ["Live"]), group(3, "Mixtape", ["Mixtape/Street"])], request=request)
    reply, _ = music.render_discography(request, result)
    assert all(name in reply for name in ["Studio albums", "Compilation", "Live", "Mixtape/Street"])
    assert "EPs and singles" in reply

@pytest.mark.asyncio
async def test_studio_scope_excludes_secondary_types_and_labels_future():
    request = DiscographyRequest("The Weeknd", "studio")
    result, _ = await lookup([group(0, "Existing"), group(1, "Compilation title", ["Compilation"]),
                             group(2, "Future title", date="2099-01-01")], request=request)
    reply, _ = music.render_discography(request, result)
    assert "Compilation title" not in reply
    assert "Upcoming / announced — Studio albums:" in reply

@pytest.mark.asyncio
async def test_pagination_reads_every_page_but_honestly_caps_display():
    request = DiscographyRequest("The Weeknd", "albums")
    result, calls = await lookup([group(i) for i in range(103)], request=request)
    reply, sources = music.render_discography(request, result)
    assert result.complete and len(result.groups) == 103 and len(calls) == 3
    assert "first 80 of 103" in reply and "displayed list is incomplete" in reply
    assert not sources[0]["provenance"]["display_complete"]

@pytest.mark.asyncio
@pytest.mark.parametrize("fault", ["duplicate", "changed_count", "empty", "wrong_offset"])
async def test_inconsistent_pages_never_claim_completeness(fault):
    def transform(data, offset):
        if offset:
            if fault == "duplicate": data["release-groups"][0]["id"] = group(0)["id"]
            if fault == "changed_count": data["release-group-count"] += 1
            if fault == "empty": data["release-groups"] = []
            if fault == "wrong_offset": data["release-group-offset"] = 0
        return data
    result, _ = await lookup([group(i) for i in range(101)], transform=transform)
    assert not result.complete and result.status in {"partial", "unavailable"}

@pytest.mark.asyncio
@pytest.mark.parametrize("field,value", [("id", 42), ("id", {}), ("secondary-types", None),
                                       ("primary-type", None), ("first-release-date", "tomorrow")])
async def test_malformed_metadata_fails_without_inventing_classification(field, value):
    rows = [group(0)]
    rows[0][field] = value
    result, _ = await lookup(rows)
    assert result.status == "unavailable" and not result.complete

@pytest.mark.asyncio
async def test_ambiguous_artist_names_do_not_choose_popularity():
    result, calls = await lookup([], search={"count": 2, "artists": [artist(), artist(identity=str(UUID(int=2)))]})
    assert result.status == "ambiguous" and len(calls) == 1

@pytest.mark.asyncio
async def test_no_fuzzy_identity_or_article_cache_collision():
    first, _ = await lookup([group(0)], request=DiscographyRequest("X", "studio"),
                            search={"count": 1, "artists": [artist("X")]})
    second, calls = await lookup([group(1)], request=DiscographyRequest("The X", "studio"),
                                search={"count": 1, "artists": [artist("The X", str(UUID(int=2)))]})
    assert first.artist_id != second.artist_id and len(calls) == 2 and not second.cached
    missing, _ = await lookup([], request=DiscographyRequest("Beyonce", "albums"),
                              search={"count": 1, "artists": [artist("Beyoncé")]})
    assert missing.status == "not_found"

@pytest.mark.asyncio
async def test_cache_keeps_original_check_time_and_production_gate_precedes_cache():
    first, _ = await lookup([group(0)])
    second, calls = await lookup([group(1)])
    assert second.cached and not calls and second.checked_at == first.checked_at
    denied, calls = await lookup([group(1)], settings=Settings(_env_file=None, env="production"))
    assert denied.status == "disabled" and not calls

@pytest.mark.asyncio
async def test_studio_and_albums_share_raw_catalogue_but_releases_remain_separate():
    rows = [group(0, "Studio"), group(1, "Collected songs", ["Compilation"])]
    studio = DiscographyRequest("The Weeknd", "studio")
    albums = DiscographyRequest("The Weeknd", "albums")
    first, _ = await lookup(rows, request=studio)
    second, calls = await lookup([], request=albums)
    reply, sources = music.render_discography(albums, second)
    assert second.cached and not calls and second.checked_at == first.checked_at
    assert "Collected songs" in reply and sources[0]["provenance"]["scope"] == "albums"
    assert sources[0]["retrieved_at"] == first.checked_at
    releases, calls = await lookup(rows, request=DiscographyRequest("The Weeknd", "releases"))
    assert not releases.cached and len(calls) == 2 and "type" not in calls[1].url.params


@pytest.mark.asyncio
@pytest.mark.parametrize("status", [429, 502, 503, 504])
async def test_transient_status_retries_once_and_reenters_rate_limiter(status):
    calls = []
    def respond(request):
        calls.append(request)
        if len(calls) == 1:
            return httpx.Response(status, headers={"Retry-After": "0"})
        if request.url.path.endswith("artist/"):
            return httpx.Response(200, json={"count": 1, "artists": [artist()]})
        return httpx.Response(200, json={"release-group-count": 1, "release-group-offset": 0,
            "release-groups": [group(0)]})
    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        result = await music.lookup_discography(DiscographyRequest("The Weeknd", "studio"),
            Settings(_env_file=None), client=client)
    assert result.complete and result.status == "success" and len(calls) == 3
    assert calls[0].url == calls[1].url
    assert music._rate_limit.await_count == 3


@pytest.mark.asyncio
@pytest.mark.parametrize("status,expected_calls", [(503, 2), (429, 2), (404, 1)])
async def test_persistent_status_stops_and_logs_content_free_failure(status, expected_calls, caplog, monkeypatch):
    # Application JSON logging normally stops propagation before pytest's root
    # handler. Capture the actual records directly without changing production
    # logging or retaining another handler after this test.
    monkeypatch.setattr(music.logger, "handlers", [caplog.handler])
    monkeypatch.setattr(music.logger, "propagate", False)
    calls = []
    def respond(request):
        calls.append(request)
        return httpx.Response(status, headers={"Retry-After": "0"}, text="private response body")
    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        result = await music.lookup_discography(DiscographyRequest("The Weeknd", "studio"),
            Settings(_env_file=None), client=client)
    assert result.status == "unavailable" and not result.complete and len(calls) == expected_calls
    failures = [row for row in caplog.records if row.name == music.__name__]
    assert len(failures) == 1 and failures[0].getMessage() == "music_catalogue.lookup_failed"
    assert failures[0].error_type == "HTTPStatusError" and failures[0].status == status
    assert not failures[0].args and not failures[0].exc_info
    assert not any(value in str(failures[0].__dict__) for value in ["The Weeknd", "musicbrainz.org", "private response body"])


@pytest.mark.asyncio
async def test_long_retry_after_refuses_retry_instead_of_waiting_unboundedly():
    calls = []
    def respond(request):
        calls.append(request)
        return httpx.Response(503, headers={"Retry-After": "3600"})
    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        result = await music.lookup_discography(DiscographyRequest("The Weeknd", "studio"),
            Settings(_env_file=None), client=client)
    assert result.status == "unavailable" and len(calls) == 1


@pytest.mark.parametrize("value,expected", [(None, 0), ("0", 0), ("1", 1), ("2", 2),
    ("3", None), ("9" * 200, None), ("invalid", 0), ("-1", 0)])
def test_retry_after_numeric_and_invalid_hints_are_bounded(value, expected):
    assert music._retry_after_seconds(value) == expected


def test_retry_after_http_dates_respect_short_wait_budget():
    now = datetime.now(timezone.utc)
    assert music._retry_after_seconds(format_datetime(now - timedelta(seconds=60))) == 0
    assert 0 <= music._retry_after_seconds(format_datetime(now + timedelta(seconds=1))) <= 1
    assert music._retry_after_seconds(format_datetime(now + timedelta(hours=1))) is None


@pytest.mark.asyncio
async def test_cancellation_during_retry_wait_propagates_without_second_request(monkeypatch):
    calls = []
    def respond(request):
        calls.append(request)
        return httpx.Response(503, headers={"Retry-After": "1"})
    sleep = AsyncMock(side_effect=asyncio.CancelledError())
    monkeypatch.setattr(music.asyncio, "sleep", sleep)
    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        with pytest.raises(asyncio.CancelledError):
            await music.lookup_discography(DiscographyRequest("The Weeknd", "studio"),
                Settings(_env_file=None), client=client)
    assert len(calls) == 1
    sleep.assert_awaited_once_with(1)


@pytest.mark.asyncio
async def test_network_failure_and_cancellation_do_not_use_model_memory():
    async def fail(_): raise httpx.ConnectError("offline")
    async with httpx.AsyncClient(transport=httpx.MockTransport(fail)) as client:
        result = await music.lookup_discography(DiscographyRequest("The Weeknd", "studio"), Settings(_env_file=None), client=client)
    reply, sources = music.render_discography(DiscographyRequest("The Weeknd", "studio"), result)
    assert result.status == "unavailable" and "can’t verify a complete list" in reply and not sources
    async def cancelled(_): raise asyncio.CancelledError()
    async with httpx.AsyncClient(transport=httpx.MockTransport(cancelled)) as client:
        with pytest.raises(asyncio.CancelledError):
            await music.lookup_discography(DiscographyRequest("The Weeknd", "studio"), Settings(_env_file=None), client=client)

@pytest.mark.asyncio
async def test_large_api_body_is_bounded():
    async with httpx.AsyncClient(transport=httpx.MockTransport(lambda _: httpx.Response(200, content=b"x" * (music.MAX_BYTES + 1)))) as client:
        result = await music.lookup_discography(DiscographyRequest("The Weeknd", "studio"), Settings(_env_file=None), client=client)
    assert result.status == "unavailable"
