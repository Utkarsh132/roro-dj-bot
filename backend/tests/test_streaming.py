import json
from unittest.mock import AsyncMock
import pytest
from fastapi.testclient import TestClient
from app.main import app, get_orchestrator
from app.schemas import ChatRequest
from app.services.chat import visible_deltas
from app.services.chat_orchestrator import ChatOrchestrator
from app.services.rag import KnowledgeBase
from app.services.exceptions import ProviderError
from test_persistence_refactor import repository
from app.config import Settings

@pytest.mark.asyncio
async def test_reasoning_tags_split_across_chunks():
    async def chunks():
        for text in ['<thi', 'nk>private', '</thi', 'nk>Hello ', 'world']:
            yield text
    assert ''.join([text async for text in visible_deltas(chunks())]) == 'Hello world'


@pytest.mark.asyncio
async def test_mlx_stream_retains_cache_and_truncation_metrics(monkeypatch):
    import httpx
    from app.services.chat import MLXProvider
    from app.services.memory import Session
    from app.schemas import CreativeProfile
    actual_client = httpx.AsyncClient
    events = [
        {'choices': [{'delta': {'content': 'Music.'}, 'finish_reason': None}]},
        {'choices': [{'delta': {}, 'finish_reason': 'length'}]},
        {'choices': [], 'usage': {'prompt_tokens': 900, 'completion_tokens': 500,
                                 'prompt_tokens_details': {'cached_tokens': 700}}},
    ]
    body = ''.join('data: ' + json.dumps(event) + '\n\n' for event in events) + 'data: [DONE]\n\n'
    transport = httpx.MockTransport(lambda request: httpx.Response(200, text=body))
    monkeypatch.setattr(httpx, 'AsyncClient', lambda **kwargs: actual_client(transport=transport, **kwargs))
    session = Session(profile=CreativeProfile(role='general'))
    session.messages.append({'role': 'user', 'content': 'hello'})
    provider = MLXProvider(Settings())
    assert ''.join([piece async for piece in provider.stream(session, 'hello')]) == 'Music.'
    original = {'prompt_eval_count': 900, 'eval_count': 500,
                'cached_prompt_tokens': 700, 'output_truncated': 1}
    assert {key: provider.metrics[key] for key in original} == original
    assert provider.metrics['provider_output_chars'] == len('Music.')
    assert provider.metrics['prompt_chars'] > 0 and provider.metrics['prompt_messages'] > 0
    assert 0 <= provider.metrics['provider_first_content_ms'] <= provider.metrics['provider_stream_ms']
    assert all(isinstance(value, (int, float)) and value >= 0 for value in provider.metrics.values())

@pytest.mark.asyncio
async def test_keyword_retrieval_never_calls_embedding(monkeypatch):
    kb = KnowledgeBase()
    kb.retrieval_mode = 'keyword'
    embed = AsyncMock(side_effect=AssertionError('Must not load embedding model'))
    monkeypatch.setattr(kb, '_embed', embed)
    first = await kb.search('Roland TR-808 drum machine')
    assert first
    assert await kb.search('Roland TR-808 drum machine') == first
    assert not embed.called
    assert len(kb._results) == 1


@pytest.mark.asyncio
async def test_retrieval_does_not_treat_reply_format_as_a_music_topic():
    from app.services.rag import tokenize
    kb = KnowledgeBase()
    kb.retrieval_mode = 'keyword'
    assert tokenize('Use at most two short bullets. Give up to three concise steps.') == []
    lyric_hits = await kb.search('Give one strength and one improvement for my lyric line.')
    assert lyric_hits and all(hit.source_path == 'verified_lyrics.md' for hit in lyric_hits)
    for query in ('Roland TR-808 analog rhythm', 'Yamaha DX7 digital FM 1983', 'Philips compact cassette Berlin'):
        hits = await kb.search(query)
        assert hits and hits[0].source_url

@pytest.mark.asyncio
async def test_stream_persists_only_completed_answer(repository, monkeypatch):
    import app.services.chat_orchestrator as module
    monkeypatch.setattr(module, 'knowledge_block', AsyncMock(return_value=('', [])))
    class Provider:
        name = 'test'
        async def stream(self, *args):
            yield 'Hello '
            yield 'music.'
    monkeypatch.setattr(module, 'get_provider', lambda _: Provider())
    service = ChatOrchestrator(Settings(), repository)
    request = ChatRequest(session_id='stream-success', message='Explain contrast in a melody.', web=False)
    stream = service.stream_chat(request)
    assert (await anext(stream))['type'] == 'status'
    assert (await anext(stream))['stage'] == 'generating'
    assert (await anext(stream))['text'] == 'Hello '
    assert repository.get_session_with_messages(request.session_id)['messages'] == []
    events = [e async for e in stream]
    assert events[-1]['type'] == 'done'
    assert events[-1]['response']['reply'] == 'Hello music.'
    assert len(repository.get_session_with_messages(request.session_id)['messages']) == 2

@pytest.mark.asyncio
async def test_stream_failure_and_cancel_do_not_save(repository, monkeypatch):
    import app.services.chat_orchestrator as module
    monkeypatch.setattr(module, 'knowledge_block', AsyncMock(return_value=('', [])))
    class Broken:
        name = 'test'
        async def stream(self, *args):
            yield 'partial'
            raise RuntimeError('offline')
    monkeypatch.setattr(module, 'get_provider', lambda _: Broken())
    service = ChatOrchestrator(Settings(), repository)
    request = ChatRequest(session_id='stream-fail', message='Explain contrast in a melody.', web=False)
    with pytest.raises(ProviderError):
        _ = [e async for e in service.stream_chat(request)]
    assert repository.get_session_with_messages(request.session_id)['messages'] == []
    stream = service.stream_chat(request)
    for _ in range(3):
        await anext(stream)
    await stream.aclose()
    assert repository.get_session_with_messages(request.session_id)['messages'] == []


def test_ndjson_route_reports_provider_error(isolated_api_storage):
    class Broken:
        repository = isolated_api_storage
        async def stream_chat(self, request):
            yield {'type': 'delta', 'text': 'partial'}
            raise ProviderError('private detail')
    app.dependency_overrides[get_orchestrator] = lambda: Broken()
    try:
        with TestClient(app) as client:
            response = client.post('/api/v1/chat/stream', json={'session_id':'route-test','message':'hello'})
        events = [json.loads(line) for line in response.text.splitlines()]
        assert response.headers['content-type'].startswith('application/x-ndjson')
        assert events[-1] == {'type':'error','message':'Model provider unavailable', 'code':'provider_unavailable'}
    finally:
        app.dependency_overrides.pop(get_orchestrator, None)


def test_long_conversation_context_is_bounded():
    from app.services.chat import build_messages
    from app.services.memory import Session
    from app.schemas import CreativeProfile
    session=Session(profile=CreativeProfile(role='producer'))
    session.messages=[{'role': 'user' if i%2==0 else 'assistant', 'content':str(i)+'x'*7000} for i in range(20)]
    session.messages.append({'role':'user','content':'Please retain this complete current request.'})
    messages=build_messages(session)
    assert messages[-1]['content'].endswith(session.messages[-1]['content'])
    assert sum(len(m['content']) for m in messages)<=14000
    assert messages[1]['role']=='user'


def test_system_cache_survives_role_and_evidence_changes():
    from app.services.chat import build_messages
    from app.services.memory import Session
    from app.schemas import CreativeProfile
    first=Session(profile=CreativeProfile(role='producer'),kb_block='[KB1] First source')
    second=Session(profile=CreativeProfile(role='singer'),kb_block='[KB2] Different source')
    first.messages=[{'role':'user','content':'Explain 808 drums'}]
    second.messages=[{'role':'user','content':'Help with my chorus'}]
    assert build_messages(first)[0]==build_messages(second)[0]
    assert '[KB1]' in build_messages(first)[-1]['content']
    assert 'singer mode' in build_messages(second)[-1]['content']


def test_runtime_load_limits_history_without_deleting_it(repository):
    from app.schemas import CreativeRole
    repository.get_or_create_session('many-turns', CreativeRole.PRODUCER)
    for index in range(25):
        repository.add_message('many-turns','user',str(index))
    runtime,_=repository.load_runtime('many-turns',CreativeRole.PRODUCER)
    assert len(runtime.messages)==20
    assert runtime.messages[0]['content']=='5'
    assert runtime.messages[-1]['content']=='24'
    assert len(repository.get_session_with_messages('many-turns')['messages'])==25


def test_studio_reads_are_exact_and_advice_still_goes_to_model():
    from app.services.studio_router import try_studio_state
    from app.schemas import StudioContext
    state=StudioContext(filename='comparison.wav',eq_db={'60':-4},position_seconds=8)
    reply=try_studio_state('Read the loaded filename and my changed EQ gain. Do you hear or control the Studio?',state)
    assert 'comparison.wav' in reply and '60Hz -4.0' in reply
    assert 'do not directly hear' in reply
    assert try_studio_state('How should I improve my EQ?',state) is None
    assert try_studio_state('Read my EQ settings.',None) is None


@pytest.mark.parametrize('message', [
    'What is my current EQ setting? Search current Ableton release news.',
    'Read my EQ settings and explain a practical mix change.',
    'What is my EQ setting and spell Eb minor?',
    'How should I improve my current EQ?',
])
def test_studio_state_does_not_swallow_another_task(message):
    from app.services.studio_router import standalone_studio_request
    assert not standalone_studio_request(message)
