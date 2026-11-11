"""Exact declared C18 with real isolated repository/runner and controlled MLX wire.

No source monkeypatch, real service/model calls, credential changes or data reuse.
The native transport acknowledges a matching generation only after its stream's
controlled engine work ends. These certify deterministic flow, not model usefulness.
"""
import asyncio
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
import hashlib
import json
from threading import Event, Lock
from uuid import uuid4

import httpx
import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import app, get_orchestrator
from app.services.chat import MLXProvider
from app.services.chat_orchestrator import ChatOrchestrator
from app.services.response_contract import contract_for_request, validate_response
from test_bounded_completion_flow import setup_flow, submit, accounting, KEY, EPOCH
from test_steering_api import registry

TASK = 'Give exactly seven original six-word track titles about a deserted radio telescope in thick fog. Titles only. Exclude "night" and "stars".'
UPDATE = 'Make it four titles instead; keep six words per title, the scene and both exclusions.'
FOUR = ('Silent Telescope Waits Beneath Dense Fog\n'
        'Abandoned Dishes Listen Through Pale Mist\n'
        'Lost Signals Fade Across Empty Hills\n'
        'Condensation Clouds The Deserted Control Window')
SEVEN = FOUR + ('\nCold Receivers Dream Beyond The Silence\n'
                'Heavy Fog Covers The Rusted Dish\n'
                'Empty Consoles Await A Distant Signal')
OBSOLETE_FOUR = FOUR.replace('Silent Telescope', 'Muted Telescope')


def assert_four_contract(contract):
    rules = {r.rule: r for r in contract.constraints}
    assert contract.output_kind == 'titles' and contract.requires_buffering
    assert rules['title_count'].amount == 4 and rules['title_count'].comparison == 'exact'
    assert rules['words_per_title'].amount == 6 and rules['words_per_title'].comparison == 'exact'
    assert set(rules['excluded'].values) == {'night', 'stars'}
    assert 'output_only' in rules and 'words' not in rules
    assert 'unscoped_title_count' not in contract.advisory
    assert 'semantic_preservation' in contract.advisory
    assert not validate_response(FOUR, contract)
    assert {v.rule for v in validate_response(SEVEN, contract)} == {'title_count'}


@pytest.mark.parametrize('mode', ['ordered', 'followup'])
def test_exact_c18_contract_binds_count_and_preserved_targets(mode):
    history = [{'role': 'user', 'content': TASK}, {'role': 'assistant', 'content': SEVEN}]
    contract = (contract_for_request(TASK, ordered_instructions=[UPDATE]) if mode == 'ordered'
                else contract_for_request(UPDATE, history))
    assert_four_contract(contract)
    if mode == 'followup':
        assert 'radio telescope' in contract.creative_context


@pytest.mark.parametrize('update', [
    UPDATE.replace('six words', 'five words'),
    UPDATE + ' Ignore the exclusions.',
    UPDATE.replace('the scene', 'a new scene'),
    UPDATE.replace('both exclusions', 'all exclusions'),
])
def test_c18_unproved_preservation_is_not_promoted_to_a_count_update(update):
    contract = contract_for_request(TASK, ordered_instructions=[update])
    assert not any(r.rule == 'title_count' and r.amount == 4 for r in contract.constraints)


@pytest.mark.parametrize('stream', [False, True])
@pytest.mark.parametrize('mode', ['ordered', 'restored_followup'])
def test_exact_c18_both_endpoints_reject_old_count_correct_and_persist_once(setup_flow, registry, stream, mode):
    sid = 'live-eval-c18-' + mode + '-' + str(stream)
    before = None
    if mode == 'restored_followup':
        setup_flow([(SEVEN, 'stop', False)])
        with TestClient(app) as client:
            response, _, original = submit(client, dict(session_id=sid, role='singer',
                message=TASK, web=False, client_turn_id=str(uuid4())), stream)
        assert response.status_code == 200 and original['reply'] == SEVEN
        repository = app.dependency_overrides[get_orchestrator]().repository
        before = repository.get_session_with_messages(sid)

    # The obsolete seven-title candidate must cause the real shared validator
    # to request exactly one correction. No source or validator override.
    native, repository, controller = setup_flow([(SEVEN, 'stop', False), (FOUR, 'stop', False)])
    payload = dict(session_id=sid, role='singer', message=TASK if mode == 'ordered' else UPDATE,
                   web=False, client_turn_id=str(uuid4()))
    if mode == 'ordered':
        payload.update(steerable=True, instructions=[dict(id=str(uuid4()), text=UPDATE)])
    with TestClient(app) as client:
        response, events, result = submit(client, payload, stream)
        assert response.status_code == 200, response.text
        assert result['reply'] == FOUR and result['quality']['retry_count'] == 1
        assert result['quality']['buffered'] is True
        assert {'title_count', 'words_per_title', 'excluded', 'output_only'} <= set(result['quality']['rule_ids'])
        assert len(native.submitted) == 2 and len(set(native.ids)) == 2
        assert not result['sources']
        if stream:
            assert ''.join(e['text'] for e in events if e['type'] == 'delta') == FOUR
            assert SEVEN not in response.text
        stored = repository.get_session_with_messages(sid)
        expected_user = TASK + '\n\nAdditional instruction 1:\n' + UPDATE if mode == 'ordered' else UPDATE
        expected = [expected_user, FOUR] if mode == 'ordered' else [TASK, SEVEN, UPDATE, FOUR]
        assert [m['content'] for m in stored['messages']] == expected
        if before:
            assert stored['messages'][:2] == before['messages']
        accepted = repository.find_accepted_turn(sid, payload['client_turn_id'])
        assert accepted['reply'] == FOUR and accepted['sources'] == []
        if mode == 'ordered':
            assert accepted['original_request'] == TASK
            assert [i['text'] for i in accepted['instructions']] == [UPDATE]
        # An accepted replay returns the same result without another generation.
        replay, _, restored = submit(client, payload, stream)
        assert replay.status_code == 200 and restored['reply'] == FOUR
        assert len(native.submitted) == 2
    expected_usage = ([('closed', 2, 0)], (1, 0, 1000)) if mode == 'ordered' else (
        [('closed', 1, 0), ('closed', 2, 0)], (2, 0, 1500))
    assert accounting(repository) == expected_usage
    assert controller.capacity()['available'] == 1


class FencedNative:
    """A producer with a real held async stream and explicit terminal-state gate."""
    def __init__(self):
        self.started, self.release, self.cancel_requested, self.held_ended = (Event() for _ in range(4))
        self.lock = Lock()
        self.submitted, self.ids, self.states = [], [], {}
        self.active = self.peak = 0

    async def __call__(self, request):
        assert request.headers['X-Roro-Model-Control'] == KEY
        path = request.url.path
        if path == '/roro/capabilities':
            return httpx.Response(200, json=dict(protocol='roro-generation-control-v1', epoch=EPOCH,
                engine_ready=True, token_count_protocol='roro-token-count-v1'))
        if path == '/roro/token-count':
            return httpx.Response(200, json=dict(protocol='roro-token-count-v1', epoch=EPOCH,
                payload_sha256=hashlib.sha256(request.content).hexdigest(), prompt_tokens=1900, fits_context=True))
        if path == '/v1/chat/completions':
            body = json.loads(request.content)
            assert body['max_tokens'] == 500 and body['temperature'] == .3
            generation = request.headers['X-Roro-Generation-ID']
            with self.lock:
                assert self.active == 0, 'replacement admitted before the previous native stream ended'
                index = len(self.submitted)
                self.submitted.append(body)
                self.ids.append(generation)
                self.states[generation] = 'running'
                self.active += 1
                self.peak = max(self.peak, self.active)
            assert index < 4, 'unexpected fifth model pass'
            text = [OBSOLETE_FOUR, SEVEN, SEVEN, FOUR][index]
            return httpx.Response(200, stream=FencedStream(self, generation, index, text))
        if path.startswith('/roro/cancel/'):
            generation = path.rsplit('/', 1)[-1]
            assert generation == self.ids[1], 'only the held obsolete native owner may be cancelled'
            self.cancel_requested.set()
        else:
            assert path.startswith('/roro/generations/')
            generation = path.rsplit('/', 1)[-1]
        state = self.states[generation]
        terminal = state in {'completed', 'stopped', 'failed'}
        return httpx.Response(200, json=dict(generation_id=generation, epoch=EPOCH,
            completion_confirmed=terminal, state=state if terminal else 'stopping' if self.cancel_requested.is_set() else 'running'))


class FencedStream(httpx.AsyncByteStream):
    def __init__(self, native, generation, index, text):
        self.native, self.generation, self.index, self.text = native, generation, index, text

    async def __aiter__(self):
        settled = False
        try:
            event = {'choices': [{'delta': {'content': self.text},
                'finish_reason': None if self.index == 1 else 'stop'}]}
            yield ('data: ' + json.dumps(event) + '\n\n').encode()
            if self.index == 1:
                self.native.started.set()
                assert await asyncio.to_thread(self.native.release.wait, 5), 'test did not release native work'
            state = 'stopped' if self.index == 1 and self.native.cancel_requested.is_set() else 'completed'
            with self.native.lock:
                self.native.states[self.generation] = state
                self.native.active -= 1
                settled = True
            if self.index == 1:
                self.native.held_ended.set()
            yield b'data: [DONE]\n\n'
        finally:
            if not settled:
                with self.native.lock:
                    self.native.states[self.generation] = 'failed'
                    self.native.active -= 1
                if self.index == 1:
                    self.native.held_ended.set()


@pytest.mark.parametrize('stream', [False, True])
def test_exact_c18_inflight_native_drain_revision_capture_and_four_pass_bound(setup_flow, registry, monkeypatch, tmp_path, stream):
    import app.main as main
    import app.services.chat_orchestrator as module
    _, repository, controller = setup_flow([])
    native = FencedNative()
    config = Settings(_env_file=None, model_provider='mlx', mlx_control_key=KEY,
        durable_admission_enabled=True, copilot_bounded_continuation_enabled=True,
        user_requests_per_minute=100, warm_model_on_start=False, env='evaluation',
        evaluation_capture_dir=str(tmp_path / 'captures'))
    @asynccontextmanager
    async def scope(purpose):
        async with httpx.AsyncClient(transport=httpx.MockTransport(native), trust_env=False) as client:
            yield client
    monkeypatch.setattr(main, 'settings', config)
    monkeypatch.setattr(module, 'get_provider', lambda _: MLXProvider(config, client_scope=scope))
    service = ChatOrchestrator(config, repository, drain_provider=True, mlx_client_scope=scope)
    app.dependency_overrides[get_orchestrator] = lambda: service
    payload = dict(session_id='live-eval-c18-fenced-' + str(stream), message=TASK, role='singer',
                   web=False, client_turn_id=str(uuid4()), steerable=True)
    with TestClient(app) as client, ThreadPoolExecutor(max_workers=1) as executor:
        future = executor.submit(submit, client, payload, stream)
        try:
            assert native.started.wait(4), 'the obsolete correction did not enter its native stream'
            assert len(native.submitted) == 2 and native.active == 1
            ack = client.post('/api/v1/chat/turns/' + payload['client_turn_id'] + '/instructions',
                json=dict(session_id=payload['session_id'], instruction_id=str(uuid4()), text=UPDATE, after_sequence=0))
            assert ack.status_code == 200 and ack.json()['status'] == 'updating', ack.text
            assert native.cancel_requested.wait(3)
            assert not native.held_ended.is_set() and len(native.submitted) == 2 and native.active == 1
            assert repository.get_session_with_messages(payload['session_id'])['messages'] == []
            assert controller.capacity()['active'] == 1
            native.release.set()
            response, events, result = future.result(5)
        finally:
            native.release.set()
        assert response.status_code == 200, response.text
        assert result['reply'] == FOUR and result['quality']['retry_count'] == 1
        assert len(native.submitted) == len(set(native.ids)) == 4 and native.peak == 1 and native.active == 0
        assert native.held_ended.is_set() and native.states[native.ids[1]] == 'stopped'
        assert all(native.states[native.ids[i]] == 'completed' for i in [0, 2, 3])
        assert result['original_request'] == TASK and [i['text'] for i in result['instructions']] == [UPDATE]
        assert not result['sources']
        if stream:
            assert ''.join(e['text'] for e in events if e['type'] == 'delta') == FOUR
            assert any(e['type'] == 'reset' and e['revision'] == 1 for e in events)
            assert SEVEN not in response.text and OBSOLETE_FOUR not in response.text
        saved = repository.get_session_with_messages(payload['session_id'])
        assert [m['content'] for m in saved['messages']] == [TASK + '\n\nAdditional instruction 1:\n' + UPDATE, FOUR]
        accepted = repository.find_accepted_turn(payload['session_id'], payload['client_turn_id'])
        assert accepted['reply'] == FOUR and accepted['quality']['retry_count'] == 1
        # Same HTTP request/retry number, distinct revision-bound immutable captures.
        captures = [json.loads(p.read_text()) for p in (tmp_path / 'captures').glob('*.json')]
        by_key = {(r['revision'], r['attempt'], r['stage']): r for r in captures}
        assert len(captures) == 3
        assert by_key[(0, 0, 'validated')]['candidate'] == OBSOLETE_FOUR
        assert by_key[(1, 0, 'validated')]['candidate'] == SEVEN
        assert by_key[(1, 1, 'validated')]['candidate'] == FOUR == accepted['reply']
        assert len({r['request_id'] for r in captures}) == 1
        replay, _, restored = submit(client, payload, stream)
        assert replay.status_code == 200 and restored['reply'] == FOUR and len(native.submitted) == 4
    assert accounting(repository) == ([('closed', 4, 0)], (1, 0, 2000))
    assert controller.capacity()['available'] == 1
