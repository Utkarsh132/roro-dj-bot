"""Source-backed album answers use shared acceptance and history."""
from unittest.mock import AsyncMock, Mock
import pytest
from app.config import Settings
from app.schemas import ChatRequest, CreativeRole
from app.services.chat_orchestrator import ChatOrchestrator
from app.services.music_catalogue import CatalogueResult
from app.services.request_timing import RequestTiming, _current
from test_music_catalogue import group, NAMES, ARTIST_ID
from test_persistence_refactor import repository

@pytest.fixture
def catalogue_runner(repository, monkeypatch):
    import app.services.chat_orchestrator as module
    result = CatalogueResult("success", "The Weeknd", ARTIST_ID,
        [group(i, name) | {"date": "2020", "primary": "Album", "secondary": []} for i, name in enumerate(NAMES)],
        expected=6, complete=True, checked_at="2026-10-21T10:00:00+00:00")
    lookup = AsyncMock(return_value=result)
    model = Mock(side_effect=AssertionError("Factual catalogue lists must not be guessed by the model"))
    monkeypatch.setattr(module, "lookup_discography", lookup)
    monkeypatch.setattr(module, "get_provider", model)
    monkeypatch.setattr(module, "web_enabled", lambda: True)
    monkeypatch.setattr(module, "knowledge_block", AsyncMock(return_value=("", [])))
    return ChatOrchestrator(Settings(_env_file=None), repository), lookup, model

@pytest.mark.asyncio
async def test_screenshot_followup_has_complete_source_backed_history(repository, catalogue_runner):
    runner, lookup, model = catalogue_runner
    runtime, version = repository.load_runtime("albums", CreativeRole.DJ)
    repository.save_turn("albums", runtime, "Who is The Weeknd?", "The Weeknd is a recording artist.", version)
    # HTTP middleware enables this collector in the actual website path. Keep
    # it active here so a new lookup span cannot break streaming after headers.
    timing = RequestTiming()
    token = _current.set(timing)
    try:
        response = await runner.handle_chat(ChatRequest(session_id="albums", message="list all the albums of his"))
    finally:
        _current.reset(token)
    assert response.provider == "catalogue" and len(response.sources) == 1
    assert all(name in response.reply for name in NAMES)
    lookup.assert_awaited_once()
    assert lookup.call_args.args[0].artist == "The Weeknd" and lookup.call_args.args[0].scope == "albums"
    assert not model.called
    assert timing.snapshot()["api_music_catalogue_count"] == 1
    assert repository.get_session_with_messages("albums")["messages"][-1]["content"] == response.reply

@pytest.mark.asyncio
async def test_unresolved_pronoun_is_clarified_without_guessing(catalogue_runner):
    runner, lookup, model = catalogue_runner
    response = await runner.handle_chat(ChatRequest(session_id="unclear", message="List all of his albums."))
    assert "Which artist" in response.reply and not lookup.called and not model.called

@pytest.mark.asyncio
async def test_disabled_web_does_not_return_an_incomplete_memory_list(catalogue_runner):
    runner, lookup, model = catalogue_runner
    response = await runner.handle_chat(ChatRequest(session_id="offline", message="List all The Weeknd studio albums.", web=False))
    assert "disabled" in response.reply and "can’t verify" in response.reply and not response.sources
    assert not lookup.called and not model.called

@pytest.mark.asyncio
async def test_lookup_outage_is_an_honest_persisted_limitation(catalogue_runner):
    runner, lookup, model = catalogue_runner
    lookup.return_value = CatalogueResult("unavailable")
    response = await runner.handle_chat(ChatRequest(session_id="outage", message="List all The Weeknd albums."))
    assert "can’t verify" in response.reply and response.quality.status == "fallback"
    assert not response.sources and not model.called
