"""Synthetic event clocks and transports; no inference or private accounts."""
import json
import math
from unittest.mock import AsyncMock

import httpx
import pytest

from app.config import Settings
from app.schemas import ChatRequest, CreativeProfile
from app.services.chat import MLXProvider
from app.services.content_timing import (
    ContentGapObserver, create_content_observer, content_snapshot, observe_content, numeric_metrics, diagnostic_log,
)
from app.services.exceptions import ResponseConstraintError
from app.services.generation_lifecycle import ProviderDrainError
from app.services.memory import Session
from app.services.request_timing import RequestTiming, _current, mark_timing, timing_snapshot, timing_stage
from test_persistence_refactor import repository
from test_response_quality import service_for, GOOD, BAD, TITLE_TASK


class Clock:
    def __init__(self, value=10.0):
        self.value = value
    def __call__(self):
        return self.value


def test_exact_first_last_gaps_and_characters_are_numeric_only():
    clock = Clock()
    observer = ContentGapObserver('provider_raw', clock=clock)
    for at, chars in [(10.1, 3), (10.5, 2), (11.5, 5), (12, 1), (12.3, 8)]:
        clock.value = at
        observer.observe(chars)
    values = observer.snapshot()
    assert values['provider_raw_chunk_count'] == 5
    assert values['provider_raw_chars'] == 19
    assert values['provider_raw_first_content_ms'] == 100
    assert values['provider_raw_last_content_ms'] == 2300
    assert values['provider_raw_gap_max_ms'] == values['provider_raw_gap_p95_ms'] == 1000
    assert values['provider_raw_gap_p95_exact'] == 1
    assert all(type(v) in (int, float) and math.isfinite(v) for v in values.values())
    assert all(not isinstance(getattr(observer, slot), str) for slot in observer.__slots__ if slot != 'surface')


def test_gap_memory_is_bounded_but_all_event_counts_and_max_remain():
    clock = Clock()
    observer = ContentGapObserver('api_delta_dispatch', clock=clock, sample_limit=2)
    for at in [10, 10.1, 10.3, 11.3, 13.3]:
        clock.value = at
        observer.observe(1)
    values = observer.snapshot()
    assert len(observer.gaps) == 2
    assert values['api_delta_dispatch_chunk_count'] == 5
    assert values['api_delta_dispatch_gap_count'] == 4
    assert values['api_delta_dispatch_gap_overflow_count'] == 2
    assert values['api_delta_dispatch_gap_max_ms'] == 2000
    assert values['api_delta_dispatch_gap_p95_ms'] == 200
    assert values['api_delta_dispatch_gap_p95_exact'] == 0


def test_nearest_rank_p95_is_distinct_from_maximum():
    clock = Clock()
    observer = ContentGapObserver('provider_raw', clock=clock)
    observer.observe(1)
    for gap in range(1, 21):
        clock.value += gap / 1000
        observer.observe(1)
    values = observer.snapshot()
    assert values['provider_raw_gap_p95_ms'] == 19
    assert values['provider_raw_gap_max_ms'] == 20


def test_noncontent_invalid_clocks_and_diagnostics_failures_are_harmless():
    clock = Clock()
    observer = ContentGapObserver('provider_visible', clock=clock)
    for value in [0, -1, '', True, None]:
        observer.observe(value)
    clock.value = float('nan')
    observer.observe(1)
    clock.value = 9
    observer.observe(1)
    clock.value = 10.1
    observer.observe(3)
    assert observer.snapshot()['provider_visible_chunk_count'] == 1
    assert observer.snapshot()['provider_visible_observation_failures'] == 2
    class Broken:
        def observe(self, _):
            raise RuntimeError('synthetic observer failure')
        def snapshot(self):
            raise RuntimeError('synthetic observer failure')
    observe_content(Broken(), 3)
    assert content_snapshot(Broken()) == {}
    class BrokenLog:
        def info(self, *_args, **_kwargs):
            raise RuntimeError('synthetic logger failure')
    diagnostic_log(BrokenLog(), 'test', {'count': 1})
    assert numeric_metrics({'good_count': 1, 'secret': 'text', 'bad': float('inf'),
                            'negative': -1, 'boolean': True, 'bad key': 10}) == {'good_count': 1}


def make_session():
    result = Session(profile=CreativeProfile(role='producer'))
    result.messages = [{'role': 'user', 'content': 'Synthetic private user material.'}]
    return result


class TimedBody(httpx.AsyncByteStream):
    def __init__(self, clock, events):
        self.clock, self.events = clock, events
    async def __aiter__(self):
        for seconds, event in self.events:
            self.clock.value = 10 + seconds
            yield ('data: ' + (event if isinstance(event, str) else json.dumps(event)) + '\n\n').encode()


def event(content='', finish=None):
    return {'choices': [{'delta': {'content': content}, 'finish_reason': finish}]}


def transport(monkeypatch, clock, events):
    import app.services.chat as module
    actual_client = httpx.AsyncClient
    mock = httpx.MockTransport(lambda _: httpx.Response(200, stream=TimedBody(clock, events)))
    monkeypatch.setattr(httpx, 'AsyncClient', lambda **kw: actual_client(transport=mock, **kw))
    monkeypatch.setattr(module.time, 'perf_counter', clock)


@pytest.mark.asyncio
async def test_raw_and_filtered_timings_distinguish_hidden_tag_wait(monkeypatch):
    clock = Clock()
    transport(monkeypatch, clock, [(.1, event('<thi')), (.5, event('nk>hidden')),
        (1.5, event(' content')), (2, event('</think>Visible')), (2.3, event(' text')),
        (3, event(finish='stop')), (3.1, '[DONE]')])
    provider = MLXProvider(Settings())
    assert ''.join([p async for p in provider.stream(make_session(), 'unused')]) == 'Visible text'
    values = provider.metrics
    assert values['provider_raw_chunk_count'] == 5
    assert values['provider_visible_chunk_count'] == 2
    assert values['provider_raw_first_content_ms'] == 100
    assert values['provider_visible_first_content_ms'] == 2000
    assert values['provider_raw_gap_max_ms'] == 1000
    assert values['provider_visible_gap_max_ms'] == 300
    assert values['provider_visible_chars'] == len('Visible text')
    assert values['provider_terminal_observed'] == values['provider_terminal_confirmed'] == 1
    assert values['provider_finish_stop'] == values['provider_done_marker'] == 1
    assert 'hidden' not in json.dumps(values) and 'Synthetic' not in json.dumps(values)


@pytest.mark.asyncio
@pytest.mark.parametrize('confirmed', [True, False])
async def test_terminal_control_confirmation_is_separate_and_fail_closed(monkeypatch, confirmed):
    clock = Clock()
    transport(monkeypatch, clock, [(.1, event('Complete', 'stop')), (.2, '[DONE]')])
    provider = MLXProvider(Settings())
    monkeypatch.setattr(provider, '_prepare_control', AsyncMock(return_value={'X-Test-Control': 'synthetic'}))
    async def confirm():
        clock.value += .25
        provider._control_terminal_state = 'completed' if confirmed else None
        return confirmed
    monkeypatch.setattr(provider, '_wait_control_completion', confirm)
    timing = RequestTiming(clock=clock)
    token = _current.set(timing)
    try:
        if confirmed:
            assert ''.join([p async for p in provider.stream(make_session(), 'unused')]) == 'Complete'
        else:
            with pytest.raises(ProviderDrainError):
                _ = [p async for p in provider.stream(make_session(), 'unused')]
        assert provider.metrics['provider_terminal_confirmation_ms'] == 250
        assert provider.metrics['provider_control_confirmation_required'] == 1
        assert provider.metrics['provider_control_confirmation_attempted'] == 1
        assert provider.metrics['provider_control_confirmed'] == int(confirmed)
        assert provider.metrics['provider_terminal_observed'] == 1
        assert provider.metrics['provider_terminal_confirmed'] == int(confirmed)
        assert timing.snapshot()['api_provider_terminal_confirmation_count'] == 1
    finally:
        _current.reset(token)


@pytest.mark.asyncio
async def test_missing_terminal_metrics_are_retained_without_accepting_eof(monkeypatch):
    clock = Clock()
    transport(monkeypatch, clock, [(.1, event('Partial'))])
    provider = MLXProvider(Settings())
    with pytest.raises(RuntimeError, match='completion event'):
        _ = [p async for p in provider.stream(make_session(), 'unused')]
    assert provider.metrics['provider_raw_chunk_count'] == 1
    assert provider.metrics['provider_terminal_observed'] == provider.metrics['provider_terminal_confirmed'] == 0


@pytest.mark.asyncio
async def test_broken_observers_do_not_change_provider_text_or_finish(monkeypatch):
    clock = Clock()
    transport(monkeypatch, clock, [(.1, event('Complete', 'stop')), (.2, '[DONE]')])
    monkeypatch.setattr(ContentGapObserver, 'observe', lambda *_: (_ for _ in ()).throw(RuntimeError('broken observer')))
    monkeypatch.setattr(ContentGapObserver, 'snapshot', lambda *_: (_ for _ in ()).throw(RuntimeError('broken observer')))
    provider = MLXProvider(Settings())
    assert ''.join([p async for p in provider.stream(make_session(), 'unused')]) == 'Complete'
    assert provider.metrics['provider_terminal_confirmed'] == 1


@pytest.mark.asyncio
@pytest.mark.parametrize('truncated,content', [(False, 'Accepted explanation.'), (True, 'Partial'), (True, '')])
async def test_constructor_fault_preserves_accepted_answer_or_truncation(repository, monkeypatch, truncated, content):
    import app.services.content_timing as timing_module
    import app.services.chat_orchestrator as module
    constructions = []
    def broken(surface, **_):
        constructions.append(surface)
        raise RuntimeError('synthetic constructor failure')
    monkeypatch.setattr(timing_module, 'ContentGapObserver', broken)
    assert create_content_observer('provider_raw') is None
    observe_content(None, 3)
    assert content_snapshot(None) == {}
    clock = Clock()
    transport(monkeypatch, clock, [(.1, event(content, 'length' if truncated else 'stop')), (.2, '[DONE]')])
    provider = MLXProvider(Settings())
    monkeypatch.setattr(module, 'get_provider', lambda _: provider)
    from app.services.chat_orchestrator import ChatOrchestrator
    service = ChatOrchestrator(Settings(), repository)
    request = ChatRequest(session_id='constructor-fault', message=TITLE_TASK if truncated else 'Explain headroom.', web=False)
    if truncated:
        with pytest.raises(ResponseConstraintError) as failure:
            _ = [e async for e in service.stream_chat(request)]
        assert failure.value.rule_ids == ['incomplete_output']
        assert repository.get_session_with_messages(request.session_id)['messages'] == []
    else:
        result = await service.handle_chat(request)
        assert result.reply == content
        saved = repository.get_session_with_messages(request.session_id)['messages']
        assert [m['content'] for m in saved] == [request.message, content]
    assert {'provider_raw', 'provider_visible', 'api_delta_dispatch'} <= set(constructions)
    assert provider.metrics['provider_terminal_confirmed'] == 1
    assert not any(key.startswith('provider_raw_') for key in provider.metrics)


@pytest.mark.asyncio
@pytest.mark.parametrize('finish_signal', [False, True])
async def test_transport_failure_cannot_promote_terminal_confirmation(monkeypatch, finish_signal):
    class BrokenBody(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield ('data: ' + json.dumps(event('Partial', 'stop' if finish_signal else None)) + '\n\n').encode()
            raise httpx.ReadError('synthetic interrupted transport')
    actual_client = httpx.AsyncClient
    mock = httpx.MockTransport(lambda _: httpx.Response(200, stream=BrokenBody()))
    monkeypatch.setattr(httpx, 'AsyncClient', lambda **kw: actual_client(transport=mock, **kw))
    provider = MLXProvider(Settings())
    monkeypatch.setattr(provider, '_prepare_control', AsyncMock(return_value={'X-Test-Control': 'synthetic'}))
    completion = AsyncMock(return_value=True)
    monkeypatch.setattr(provider, '_wait_control_completion', completion)
    with pytest.raises(httpx.ReadError):
        _ = [p async for p in provider.stream(make_session(), 'unused')]
    # Preserve the existing fail-closed drain protocol: a torn transport is not
    # repaired into acceptance by timing code or by a hypothetical later ack.
    completion.assert_not_awaited()
    assert provider.metrics['provider_terminal_observed'] == int(finish_signal)
    assert provider.metrics['provider_terminal_confirmed'] == 0
    assert provider.metrics['provider_control_confirmation_required'] == 1
    assert provider.metrics['provider_control_confirmation_attempted'] == 0
    assert provider.metrics['provider_control_confirmed'] == 0


@pytest.mark.asyncio
async def test_native_ack_after_silent_eof_is_not_complete_answer(monkeypatch):
    clock = Clock()
    transport(monkeypatch, clock, [(.1, event('Partial'))])
    provider = MLXProvider(Settings())
    monkeypatch.setattr(provider, '_prepare_control', AsyncMock(return_value={'X-Test-Control': 'synthetic'}))
    async def completed_owner():
        provider._control_terminal_state = 'completed'
        return True
    completion = AsyncMock(side_effect=completed_owner)
    monkeypatch.setattr(provider, '_wait_control_completion', completion)
    with pytest.raises(RuntimeError, match='completion event'):
        _ = [p async for p in provider.stream(make_session(), 'unused')]
    completion.assert_awaited_once()
    assert provider.metrics['provider_control_confirmation_attempted'] == 1
    assert provider.metrics['provider_control_confirmed'] == 1
    assert provider.metrics['provider_terminal_observed'] == 0
    assert provider.metrics['provider_terminal_confirmed'] == 0


def test_timing_wrappers_never_mask_application_failure(monkeypatch):
    timing = RequestTiming()
    token = _current.set(timing)
    def broken(*_):
        raise RuntimeError('observer failed')
    monkeypatch.setattr(timing, 'record', broken)
    monkeypatch.setattr(timing, 'mark', broken)
    monkeypatch.setattr(timing, 'snapshot', broken)
    try:
        mark_timing('entry_to_first_delta')
        assert timing_snapshot() == {}
        with pytest.raises(ValueError, match='business failure'), timing_stage('provider_terminal_confirmation'):
            raise ValueError('business failure')
    finally:
        _current.reset(token)


@pytest.mark.asyncio
@pytest.mark.parametrize('fault', ['initialization', 'collector', 'logger'])
async def test_http_observability_fault_never_breaks_application_or_context(monkeypatch, fault):
    import app.middleware.request_timing as module
    def broken(*_args, **_kwargs):
        raise RuntimeError('synthetic diagnostics failure')
    if fault == 'initialization':
        monkeypatch.setattr(module, 'RequestTiming', broken)
    elif fault == 'collector':
        timing = RequestTiming()
        timing.mark = timing.snapshot = timing.elapsed = broken
        monkeypatch.setattr(module, 'RequestTiming', lambda: timing)
    else:
        monkeypatch.setattr(module.logger, 'info', broken)
    sent = []
    async def application(_scope, _receive, send):
        await send({'type': 'http.response.start', 'status': 200, 'headers': []})
        await send({'type': 'http.response.body', 'body': b'synthetic response'})
    async def send(message):
        sent.append(message)
    await module.RequestTimingMiddleware(application)(
        {'type': 'http', 'path': '/api/v1/chat'}, None, send)
    assert sent[-1]['body'] == b'synthetic response'
    from app.services.request_timing import current_timing
    assert current_timing() is None


@pytest.mark.asyncio
@pytest.mark.parametrize('constrained', [True, False])
async def test_dispatch_counts_distinguish_buffered_from_ordinary(repository, monkeypatch, constrained):
    message, reply = (TITLE_TASK, GOOD) if constrained else ('Explain headroom.', 'One sentence.\nAnother sentence.')
    service, _ = service_for(repository, monkeypatch, [reply])
    events = [e async for e in service.stream_chat(ChatRequest(session_id='gap-dispatch', message=message, web=False))]
    values = events[-1]['response']['performance']
    assert values['api_delta_dispatch_chars'] == len(reply)
    assert values['api_delta_dispatch_chunk_count'] == (1 if constrained else 2)
    assert values['path_model_buffered'] == int(constrained)
    assert values['path_model_streamed'] == int(not constrained)
    assert values['buffered_constraints'] == int(constrained)


@pytest.mark.asyncio
async def test_truncated_attempt_logs_terminal_metrics_and_no_saved_turn(repository, monkeypatch):
    import app.services.chat_orchestrator as module
    logs = []
    capture = lambda event, **kw: logs.append((event, kw['extra']))
    monkeypatch.setattr(module.logger, 'info', capture)
    monkeypatch.setattr(module.logger, 'warning', capture)
    class Truncated:
        name = 'synthetic-truncated'
        metrics = {}
        async def stream(self, *_):
            yield 'Partial synthetic text'
            self.metrics = {'output_truncated': 1, 'provider_terminal_confirmed': 1,
                            'provider_raw_chunk_count': 1, 'provider_terminal_confirmation_ms': 8}
    monkeypatch.setattr(module, 'get_provider', lambda _: Truncated())
    from app.services.chat_orchestrator import ChatOrchestrator
    with pytest.raises(ResponseConstraintError):
        _ = [e async for e in ChatOrchestrator(Settings(), repository).stream_chat(
            ChatRequest(session_id='gap-truncated', message=TITLE_TASK, web=False))]
    records = [r for event, r in logs if event == 'chat.content_timing']
    assert len(records) == 1
    assert 'session_id' not in records[0]
    assert records[0]['performance']['provider_terminal_confirmed'] == 1
    assert records[0]['performance']['output_truncated'] == 1
    failure = next(r for event, r in logs if event == 'chat.constraint_failed')
    assert failure['performance']['provider_raw_chunk_count'] == 1
    assert repository.get_session_with_messages('gap-truncated')['messages'] == []
    assert 'Partial synthetic text' not in json.dumps(logs)


@pytest.mark.asyncio
async def test_correction_retains_separate_attempt_receipts(repository, monkeypatch):
    import app.services.chat_orchestrator as module
    logs = []
    monkeypatch.setattr(module.logger, 'info', lambda event, **kw: logs.append((event, kw['extra'])))
    service, _ = service_for(repository, monkeypatch, [BAD, GOOD])
    result = await service.handle_chat(ChatRequest(session_id='gap-correction', message=TITLE_TASK, web=False))
    records = [r for event, r in logs if event == 'chat.content_timing']
    assert [r['retry_count'] for r in records] == [0, 1]
    assert result.quality.retry_count == 1
    assert result.performance['api_delta_dispatch_chunk_count'] == 1
    assert result.performance['api_delta_dispatch_chars'] == len(GOOD)
