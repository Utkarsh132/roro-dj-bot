from unittest.mock import AsyncMock

import pytest

from app.config import Settings
from app.schemas import ChatRequest
from app.services.chat_orchestrator import ChatOrchestrator
from app.services.exceptions import ProviderError, ResponseConstraintError
from test_persistence_refactor import repository


@pytest.mark.asyncio
async def test_guided_followup_avoids_provider_and_unrelated_sources(repository, monkeypatch):
    import app.services.chat_orchestrator as module
    knowledge = AsyncMock(side_effect=AssertionError("Guided turns need no retrieval"))
    monkeypatch.setattr(module, "knowledge_block", knowledge)
    monkeypatch.setattr(module, "get_provider", lambda _: pytest.fail("Guided turns need no model"))
    service = ChatOrchestrator(Settings(), repository)
    request = ChatRequest(session_id="guided-integration", role="singer", web=False,
                          message="Help me write a song. Ask one question at a time. No lyrics yet.")
    first = await service.handle_chat(request)
    assert first.provider == "guided"
    assert first.reply.count("?") == 1 and "\n" not in first.reply
    request.message = "It should feel hopeful."
    second = await service.handle_chat(request)
    assert second.provider == "guided" and second.reply != first.reply
    assert second.reply.count("?") == 1 and not second.sources
    assert not knowledge.called


@pytest.mark.asyncio
async def test_plan_stream_has_all_phases_despite_small_format_limit(repository):
    service = ChatOrchestrator(Settings(), repository)
    events = [event async for event in service.stream_chat(ChatRequest(
        session_id="plan-integration", role="dj", web=False,
        message="Plan a 60-minute melodic techno set from 120 to 128 BPM. Use one sentence."
    ))]
    response = events[-1]["response"]
    assert response["provider"] == "planner"
    for phase in ("warm-up", "build", "peak", "cooldown"):
        assert phase in response["reply"].lower()
    assert "60" in response["reply"] and "128" in response["reply"]
    stored = repository.get_session_with_messages("plan-integration")
    assert stored["messages"][-1]["content"] == response["reply"]


@pytest.mark.asyncio
async def test_explicit_full_set_plan_overrides_guided_followup(repository):
    service = ChatOrchestrator(Settings(), repository)
    request = ChatRequest(session_id='guided-set-followup', role='dj', web=False,
                          message='Help me plan a DJ set. Ask one question at a time.')
    assert (await service.handle_chat(request)).provider == 'guided'
    request.message = '60 minutes of melodic techno, from 120 to 128 BPM. Give the full set plan.'
    result = await service.handle_chat(request)
    assert result.provider == 'planner'
    for phase in ('warm-up', 'build', 'peak', 'cooldown'):
        assert phase in result.reply.lower()
    assert '128' in result.reply


@pytest.mark.asyncio
async def test_web_provenance_is_cited_and_saved(repository, monkeypatch):
    import app.services.chat_orchestrator as module
    sources = [dict(title="Publisher story", url="https://newsroom.spotify.com/story/",
                    publisher="Spotify", published_at="2026-09-17",
                    publication_date_source="meta article:published_time",
                    retrieved_at="2026-10-05T18:00:00+00:00", verification_status="verified_official",
                    source_excerpt="A short page description.", page_status="fetched",
                    page_checked_at="2026-10-05T18:00:00+00:00", page_excerpt="Published September 17, 2026. Spotify announced a new feature."),
               dict(title="Unused result", url="https://example.com/")]
    monkeypatch.setattr(module, "knowledge_block", AsyncMock(return_value=("", [])))
    from app.services.search_providers import RetrievalReport
    monkeypatch.setattr(module, "retrieve_web", AsyncMock(return_value=RetrievalReport(
        sources, "fixture", "success", True, "miss", 1, 2, 2, 1, None, {"fetched": 1})))
    monkeypatch.setattr(module, "web_enabled", lambda: True)
    class Provider:
        name = "test"
        complete = AsyncMock(return_value="This story was published September 17, 2026. [1]")
    monkeypatch.setattr(module, "get_provider", lambda _: Provider())
    result = await ChatOrchestrator(Settings(), repository).handle_chat(ChatRequest(
        session_id="web-provenance", message="Look up recent Spotify news."))
    assert len(result.sources) == 1
    assert result.sources[0].published_at == "2026-09-17"
    stored = repository.get_session_with_messages("web-provenance")["messages"][-1]["sources"]
    assert stored == [source.model_dump(mode="json") for source in result.sources]


@pytest.mark.asyncio
async def test_forbidden_lyric_draft_is_not_displayed_or_saved(repository, monkeypatch):
    import app.services.chat_orchestrator as module
    monkeypatch.setattr(module, "knowledge_block", AsyncMock(return_value=("", [])))
    class Provider:
        name = "test"
        async def stream(self, *args):
            yield "Here is a hook:\nA new drafted lyric line\nAnother new drafted lyric line"
    monkeypatch.setattr(module, "get_provider", lambda _: Provider())
    events = []
    with pytest.raises(ResponseConstraintError) as failure:
        async for event in ChatOrchestrator(Settings(), repository).stream_chat(ChatRequest(
            session_id="no-lyrics-guard", message="Critique my imagery without writing lyrics.", web=False)):
            events.append(event)
    assert failure.value.retry_count == 1
    assert all(event["type"] != "delta" for event in events)
    assert repository.get_session_with_messages("no-lyrics-guard")["messages"] == []


@pytest.mark.asyncio
async def test_guided_policy_is_persisted_beyond_recent_history(repository, monkeypatch):
    import app.services.chat_orchestrator as module
    monkeypatch.setattr(module, 'get_provider', lambda _: pytest.fail('Guided replies should stay local'))
    service = ChatOrchestrator(Settings(), repository)
    request = ChatRequest(session_id='long-guided-state', role='singer', web=False,
                          message='Help me develop my song. One question at a time. No lyrics yet.')
    await service.handle_chat(request)
    for index in range(12):
        request.message = f'My answer number {index} is hopeful.'
        result = await service.handle_chat(request)
        assert result.provider == 'guided' and result.reply.count('?') == 1
    runtime, _ = repository.load_runtime(request.session_id, request.role)
    assert len(runtime.messages) == 20
    assert runtime.profile.preferences['guided_questions'] == 'on'
    assert runtime.profile.preferences['lyric_drafting'] == 'paused'


def test_grouped_knowledge_citations_preserve_every_used_source():
    from app.services.rag import cited_knowledge_sources
    sources = [{'title': 'One', 'marker': '[KB1]'}, {'title': 'Two', 'marker': '[KB2]'}]
    assert cited_knowledge_sources('A fact [KB1, KB2].', sources) == sources
    assert cited_knowledge_sources('A suggestion [KB2, project-authored advice].', sources) == sources[1:]


@pytest.mark.asyncio
@pytest.mark.parametrize('stream', [False, True])
@pytest.mark.parametrize('prefix', ['Give the complete', 'Write a full', 'No more discovery questions. Give a'])
async def test_missing_genre_plan_and_revision_reach_model_without_another_interview(repository, monkeypatch, stream, prefix):
    import app.services.chat_orchestrator as module
    from app.services.chat import build_messages

    seen = []
    reply = ('0–5 min: quiet instrumental opening at 124 BPM.\n'
             '5–15 min: build gently at 124 BPM.\n'
             '15–25 min: restrained peak at 124 BPM.\n'
             '25–30 min: quiet instrumental ending at 124 BPM. No speaking.')

    class Provider:
        name = 'fixture-plan-model'
        async def complete(self, session, message):
            seen.append(build_messages(session)); return reply
        async def stream(self, session, message):
            seen.append(build_messages(session)); yield reply

    monkeypatch.setattr(module, 'get_provider', lambda _: Provider())
    monkeypatch.setattr(module, 'knowledge_block', AsyncMock(return_value=('', [])))
    monkeypatch.setattr(module, 'web_enabled', lambda: False)
    service = ChatOrchestrator(Settings(model_provider='fallback', warm_model_on_start=False), repository)
    request = ChatRequest(session_id=f'full-plan-no-genre-{stream}-{prefix}', role='dj', web=False,
                          message='Help me plan a gallery DJ set, one question at a time. No lyrics.')
    assert (await service.handle_chat(request)).provider == 'guided'
    request.message = (prefix + ' quiet instrumental 30-minute gallery DJ set plan at 124 BPM. '
                       'Keep the opening and ending quiet. No speaking. At most 80 words.')

    async def submit():
        if not stream: return await service.handle_chat(request)
        events = [event async for event in service.stream_chat(request)]
        assert events[-1]['type'] == 'done'
        from app.schemas import ChatResponse
        return ChatResponse.model_validate(events[-1]['response'])

    result = await submit()
    assert result.provider == 'fixture-plan-model' and result.reply == reply
    assert len(seen) == 1 and request.message in seen[0][-1]['content']
    assert 'provide the plan now; missing genre alone is not a blocker' in seen[0][-1]['content']
    runtime, _ = repository.load_runtime(request.session_id, request.role)
    assert runtime.profile.preferences['guided_questions'] == 'off'
    assert runtime.profile.preferences['lyric_drafting'] == 'paused'
    request.message = 'Keep the 30 minutes and 124 BPM, instrumental scope and quiet opening/ending; revise only the middle.'
    revised = await submit()
    assert revised.provider == 'fixture-plan-model' and revised.reply == reply
    assert len(seen) == 2 and 'No speaking' in str(seen[1])
    assert 'The user forbids new lyrics' in seen[1][-1]['content']
    stored = repository.get_session_with_messages(request.session_id)['messages']
    assert len(stored) == 6 and stored[-1]['content'] == reply
