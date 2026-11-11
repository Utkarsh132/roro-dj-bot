"""Controlled live-evidence lifecycle fixtures; no provider-access claims."""
import copy
import json
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import app, get_orchestrator
from app.schemas import ChatRequest
from app.services.chat_orchestrator import ChatOrchestrator
from app.services.exceptions import ProviderError, ResponseConstraintError, SessionConflictError, AuthenticationVerificationUnavailableError
from app.services.search_providers import RetrievalReport
from app.services.web_grounding import validate_web_answer
from test_persistence_refactor import repository

PAGE = dict(title='Publisher release', url='https://www.ableton.com/en/blog/fixture/', marker='[1]',
    publisher='Ableton', provider='fixture', source_kind='official_announcement',
    page_status='fetched', page_checked_at='2026-10-08T10:00:00+00:00',
    retrieved_at='2026-10-08T10:00:00+00:00', published_at='2026-09-24',
    publication_date_source='meta article:published_time', verification_status='verified_official',
    page_excerpt='Live 12.4 is available in beta. Published September 24, 2026. This beta adds new controls.')
TASK = 'Look up current Ableton release information. Under 130 words.'
GOOD = 'Ableton describes Live 12.4 as a beta; the page does not establish stable availability. [1]'
BAD = 'The stable release is Live 12.5. [1]'


@pytest.mark.parametrize('answer,rule', [
    (GOOD, None), ('Live version 12.5 was released. [1]', 'web_version'),
    ('The page does not announce Live 99.0. [1]', None),
    ('Live 12.4 is a stable release. [1]', 'web_release_status'),
    ('Live 12.4 is a stable release, not just for DJs. [1]', 'web_release_status'),
    ('Live 12.4 is not a stable release. [1]', None),
    ('Published on 2026-10-08. [1]', 'web_publication_date'),
    ('Published October 8, 2026. [1]', 'web_publication_date'),
    ('Published September 24, 2026. [1]', None),
    ('The current release is verified [9].', 'web_citation'),
    ('An announcement was released today.', 'web_citation'),
    ('This page says beta [1, 9].', 'web_citation'),
    ('This page says beta [1, KB99].', 'web_citation'),
    ('See https://invented.example/story. [1]', 'web_url'),
])
def test_narrow_page_grounding(answer, rule):
    violations = validate_web_answer(answer, [PAGE], True)
    assert (not violations) if rule is None else rule in {v.rule for v in violations}


def test_snippet_and_modified_date_do_not_verify_publication():
    page = {**PAGE, 'page_status': 'not_checked', 'published_at': None, 'modified_at': '2026-10-08'}
    assert 'web_page_evidence' in {v.rule for v in validate_web_answer('It was published on 2026-10-08. [1]', [page], True)}
    page['page_status'] = 'fetched'
    assert 'web_publication_date' in {v.rule for v in validate_web_answer('Published October 8, 2026. [1]', [page], True)}


def setup_runner(repository, monkeypatch, replies, sources=None):
    import app.services.chat_orchestrator as module
    sources = [copy.deepcopy(PAGE)] if sources is None else sources
    report = RetrievalReport(sources, 'fixture', 'success' if sources else 'empty', True, 'miss', 2, 3,
        len(sources), sum(s.get('page_status') == 'fetched' for s in sources), None, {})
    search = AsyncMock(return_value=report)
    monkeypatch.setattr(module, 'retrieve_web', search)
    monkeypatch.setattr(module, 'web_enabled', lambda: True)
    monkeypatch.setattr(module, 'knowledge_block', AsyncMock(return_value=('', [])))
    class Provider:
        name = 'fixture-model'
        metrics = {}
        def __init__(self):
            self.replies = iter(replies)
            self.sessions = []
        async def complete(self, session, message):
            self.sessions.append(copy.deepcopy(session))
            value = next(self.replies)
            if isinstance(value, Exception):
                raise value
            return value
    provider = Provider()
    monkeypatch.setattr(module, 'get_provider', lambda _: provider)
    save = Mock(wraps=repository.save_turn)
    monkeypatch.setattr(repository, 'save_turn', save)
    return ChatOrchestrator(Settings(model_provider='fallback'), repository), provider, search, save


@pytest.mark.parametrize('streaming', [False, True])
@pytest.mark.parametrize('replies,status,retries', [([GOOD], 'accepted', 0), ([BAD, GOOD], 'corrected', 1), ([BAD, BAD], 'fallback', 1)])
def test_endpoints_accept_only_grounded_reply(repository, monkeypatch, streaming, replies, status, retries, authenticate_http_repository):
    authenticate_http_repository(repository)
    runner, provider, search, save = setup_runner(repository, monkeypatch, replies)
    app.dependency_overrides[get_orchestrator] = lambda: runner
    try:
        with TestClient(app) as client:
            response = client.post('/api/v1/chat' + ('/stream' if streaming else ''),
                json={'session_id':'live-fixture', 'message':TASK})
        assert response.status_code == 200
        if streaming:
            events = [json.loads(line) for line in response.text.splitlines()]
            result = events[-1]['response']
            assert BAD not in ''.join(e['text'] for e in events if e['type'] == 'delta')
            assert 'retrieving' in {e.get('stage') for e in events}
        else:
            result = response.json()
        assert result['quality']['status'] == status and result['quality']['retry_count'] == retries
        assert result['quality']['buffered']
        assert result['retrieval']['used_source_count'] == (0 if status == 'fallback' else 1)
        assert len(provider.sessions) == retries + 1 and save.call_count == 1
        saved = repository.get_session_with_messages('live-fixture')['messages']
        assert [m['content'] for m in saved] == [TASK, result['reply']]
        assert saved[-1]['sources'] == result['sources']
        if retries:
            assert provider.sessions[0].messages == provider.sessions[1].messages
    finally:
        app.dependency_overrides.clear()


@pytest.mark.asyncio
@pytest.mark.parametrize('sources', [[], [{'title':'Only a snippet','url':'https://example.com','snippet':'Live 12.5 now'}]])
async def test_missing_page_evidence_does_not_invoke_model(repository, monkeypatch, sources):
    runner, provider, _, save = setup_runner(repository, monkeypatch, [], sources)
    result = await runner.handle_chat(ChatRequest(session_id='live-missing', message=TASK))
    assert 'couldn’t verify' in result.reply and not result.sources
    assert result.quality.status == 'fallback' and not provider.sessions and save.call_count == 1


@pytest.mark.asyncio
async def test_mixed_live_tools_are_not_lost_to_direct_routing(repository, monkeypatch):
    runner, provider, search, _ = setup_runner(repository, monkeypatch, [GOOD])
    result = await runner.handle_chat(ChatRequest(session_id='live-mixed', message=
        'Spell D minor and calculate 8 bars of 3/4 at 90 quarter-note BPM. Look up current Ableton release information. Under 160 words.'))
    assert len(result.tool_evidence) == 2 and '16 seconds' in result.reply and result.sources[0].provider == 'fixture'
    assert len(provider.sessions) == 1 and search.await_count == 1
    assert 'calculate' not in search.call_args.args[0].lower()


@pytest.mark.asyncio
async def test_mixed_missing_evidence_preserves_supported_facts(repository, monkeypatch):
    runner, provider, _, _ = setup_runner(repository, monkeypatch, [], [])
    result = await runner.handle_chat(ChatRequest(session_id='live-mixed-missing', message=
        'Spell D minor and calculate 8 bars of 3/4 at 90 quarter-note BPM. Look up current Ableton news.'))
    assert 'D, F, A' in result.reply and '16 seconds' in result.reply
    assert result.tool_evidence and not result.sources and not provider.sessions


@pytest.mark.asyncio
async def test_disabled_search_does_not_invent_current_facts(repository, monkeypatch):
    runner, provider, search, _ = setup_runner(repository, monkeypatch, [])
    result = await runner.handle_chat(ChatRequest(session_id='live-disabled', message=TASK, web=False))
    assert result.retrieval.status == 'disabled' and not provider.sessions and not search.called
    assert 'couldn’t verify' in result.reply


@pytest.mark.asyncio
@pytest.mark.parametrize('streaming', [False, True])
@pytest.mark.parametrize('web_enabled_in_request', [False, True])
@pytest.mark.parametrize('structured', [False, True])
async def test_negative_lookup_reads_supplied_text_or_state_without_false_fallback(
        repository, monkeypatch, streaming, web_enabled_in_request, structured):
    from app.schemas import StudioContext
    runner, provider, search, save = setup_runner(repository, monkeypatch,
        ['The supplied 700 Hz control is a 2 dB boost; that is a setting, not a measurement.'])
    request = ChatRequest(session_id='fresh-negative-lookup',
        message='My bell EQ is set to +2 dB at 700 Hz. What is my 700 Hz EQ gain? Do not search the web.',
        studio=StudioContext(filename='synthetic.wav', eq_db={'700': 2}) if structured else None,
        web=web_enabled_in_request)
    if streaming:
        events = [event async for event in runner.stream_chat(request)]
        result = events[-1]['response']
        assert not any(event.get('stage') == 'retrieving' for event in events)
    else:
        result = (await runner.handle_chat(request)).model_dump(mode='json')
    assert result['quality']['status'] != 'fallback'
    assert 'web_grounding' not in result['quality']['rule_ids']
    assert result['provider'] == ('studio' if structured else 'fixture-model')
    assert len(provider.sessions) == (0 if structured else 1)
    assert save.call_count == 1
    assert len(repository.get_session_with_messages(request.session_id)['messages']) == 2
    search.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize('streaming', [False, True])
async def test_forbidden_lookup_does_not_answer_current_facts_from_model_memory(repository, monkeypatch, streaming):
    runner, provider, search, save = setup_runner(repository, monkeypatch, [])
    request = ChatRequest(session_id='fresh-forbidden-current',
        message='Do not browse. What is the current official sampler version?', web=True)
    if streaming:
        events = [event async for event in runner.stream_chat(request)]
        result = events[-1]['response']
        assert not any(event.get('stage') == 'retrieving' for event in events)
    else:
        result = (await runner.handle_chat(request)).model_dump(mode='json')
    assert result['quality']['status'] == 'fallback' and 'web_grounding' in result['quality']['rule_ids']
    assert result['provider'] == 'evidence' and not provider.sessions
    search.assert_not_awaited()
    assert save.call_count == 1
    assert 'couldn’t verify' in result['reply']


@pytest.mark.asyncio
async def test_stable_local_query_preserves_topic_without_search(repository, monkeypatch):
    import app.services.chat_orchestrator as module
    runner, provider, search, _ = setup_runner(repository, monkeypatch, ['Disco grew through club culture. [KB1]'])
    knowledge = AsyncMock(return_value=('Reviewed history', [{'title':'Disco', 'marker':'[KB1]', 'kind':'knowledge'}]))
    monkeypatch.setattr(module, 'knowledge_block', knowledge)
    result = await runner.handle_chat(ChatRequest(session_id='local-history', message='Explain the origins of disco.'))
    assert 'disco' in knowledge.call_args.args[0].lower() and not search.called
    assert len(result.sources) == 1


@pytest.mark.asyncio
async def test_correction_outage_and_cancel_never_save(repository, monkeypatch):
    runner, _, _, save = setup_runner(repository, monkeypatch, [BAD, ProviderError('offline')])
    with pytest.raises(ProviderError):
        await runner.handle_chat(ChatRequest(session_id='live-outage', message=TASK))
    assert not save.called
    runner, _, _, save = setup_runner(repository, monkeypatch, [BAD, GOOD])
    stream = runner.stream_chat(ChatRequest(session_id='live-stop', message=TASK))
    async for event in stream:
        if event.get('stage') == 'correcting':
            break
    await stream.aclose()
    assert not save.called and repository.get_session_with_messages('live-stop')['messages'] == []


@pytest.mark.asyncio
async def test_conflict_or_incomplete_provider_never_exposes_candidate(repository, monkeypatch):
    runner, provider, _, save = setup_runner(repository, monkeypatch, [GOOD])
    save.side_effect = SessionConflictError('changed')
    events = []
    with pytest.raises(SessionConflictError):
        async for event in runner.stream_chat(ChatRequest(session_id='live-conflict', message=TASK)):
            events.append(event)
    assert not any(e['type'] == 'delta' for e in events)
    runner, provider, _, save = setup_runner(repository, monkeypatch, [GOOD])
    async def cut(session, message):
        provider.metrics = {'output_truncated': True}
        yield GOOD
    provider.stream = cut
    with pytest.raises(ResponseConstraintError):
        await runner.handle_chat(ChatRequest(session_id='live-cut', message=TASK))
    assert not save.called

@pytest.mark.asyncio
async def test_missing_live_pages_keep_supplied_studio_state(repository,monkeypatch):
    from app.schemas import StudioContext
    runner,provider,search,_=setup_runner(repository,monkeypatch,[],[])
    result=await runner.handle_chat(ChatRequest(session_id='mixed-studio',message=
        'Report my Studio filename and EQ gains. Search current Ableton release news.',
        studio=StudioContext(filename='PRIVATE.wav',eq_db={'120':-2})))
    assert 'PRIVATE.wav' in result.reply and '-2' in result.reply and 'couldn’t verify' in result.reply
    assert 'PRIVATE' not in search.call_args.args[0] and not provider.sessions


@pytest.mark.asyncio
@pytest.mark.parametrize('streaming', [False, True])
@pytest.mark.parametrize('message,expected', [
    ('What is my current 120 Hz EQ setting?', '120 Hz EQ: +0.5 dB'),
    ('Which gain is supplied at 1 kHz right now?', '1000 Hz EQ: -2.0 dB'),
    ('What is my current 60 Hz EQ setting?', '60 Hz EQ: +0.0 dB'),
    ('What is my current 90 Hz EQ setting?', 'No 90 Hz EQ setting was supplied'),
    ('What is my current 250 Hz EQ setting?', '250 Hz EQ: +0.25 dB'),
])
async def test_current_studio_controls_skip_public_search_and_persist_direct_answer(repository, monkeypatch, streaming, message, expected):
    from app.schemas import StudioContext
    runner, provider, search, save = setup_runner(repository, monkeypatch, [], [])
    request = ChatRequest(session_id='studio-local', message=message,
        studio=StudioContext(filename='synthetic.wav', eq_db={'120': .5, '1000': -2, '60': 0, '250': .25}))
    events = []
    if streaming:
        events = [event async for event in runner.stream_chat(request)]
        result = events[-1]['response']
        assert not any(event.get('stage') == 'retrieving' for event in events)
    else:
        result = (await runner.handle_chat(request)).model_dump(mode='json')
    assert expected in result['reply'] and result['provider'] == 'studio'
    assert 'verify' not in result['reply'] and result['sources'] == []
    search.assert_not_called()
    assert not provider.sessions and save.call_count == 1
    assert repository.get_session_with_messages('studio-local')['messages'][-1]['content'] == result['reply']


@pytest.mark.parametrize('streaming', [False, True])
def test_unavailable_verification_at_acceptance_never_saves_or_reports_logout(repository, monkeypatch, authenticate_http_repository, streaming):
    authenticate_http_repository(repository)
    runner, _, _, save = setup_runner(repository, monkeypatch, [], [])
    save.side_effect = AuthenticationVerificationUnavailableError('private failure detail')
    app.dependency_overrides[get_orchestrator] = lambda: runner
    try:
        with TestClient(app) as client:
            response = client.post('/api/v1/chat' + ('/stream' if streaming else ''),
                json={'session_id': 'unavailable-acceptance', 'message': 'Spell Eb minor triad.', 'web': False})
        if streaming:
            events = [json.loads(line) for line in response.text.splitlines()]
            assert events[-1]['code'] == 'auth_unavailable'
            assert not any(event['type'] in {'delta', 'done', 'auth_error'} for event in events)
        else:
            assert response.status_code == 503 and response.json()['code'] == 'auth_unavailable'
        assert 'private failure detail' not in response.text
        assert repository.get_session_with_messages('unavailable-acceptance')['messages'] == []
    finally:
        app.dependency_overrides.clear()

@pytest.mark.asyncio
async def test_missing_live_pages_keep_pronunciation_and_attribution(repository,monkeypatch):
    runner,provider,_,_=setup_runner(repository,monkeypatch,[],[])
    result=await runner.handle_chat(ChatRequest(session_id='mixed-rhyme',message=
        'Do boat and coat rhyme in General American English? Search current Ableton release news.'))
    assert result.pronunciation['comparisons'] and 'General American' in result.reply
    assert 'couldn’t verify' in result.reply and result.sources and all(s.kind=='knowledge' for s in result.sources)
    assert any(s.license for s in result.sources) and not provider.sessions
