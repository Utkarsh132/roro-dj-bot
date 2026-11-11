"""Bounded MLX transport integration; HTTPX mocks, no native/model execution."""
import asyncio
import copy
import hashlib
import json

import httpx
import pytest

from app.config import Settings
from app.schemas import CreativeProfile
from app.services.chat import MLXProvider, build_messages
from app.services.completion_recovery import BoundedSubmissionRefused, ContinuationBoundaryError
from app.services.generation_lifecycle import ProviderDrainError, drained_provider_text
from app.services.memory import Session
from app.services.response_contract import repair_context
from test_pooled_provider_control import owned_clients

EPOCH = 'c' * 32
KEY = 'synthetic-count-control-key-' + 'x' * 32
PREFIX = 'Keep the original scene and the ba'


def session():
    return Session(profile=CreativeProfile(role='producer'),
        messages=[{'role': 'user', 'content': 'Complete the synthetic task and all its supplied requirements.'}])


def sse(text, reason):
    return httpx.Response(200, text='data: ' + json.dumps({
        'choices': [{'delta': {'content': text}, 'finish_reason': reason}]}) + '\n\ndata: [DONE]\n\n')


class Native:
    def __init__(self):
        self.requests, self.submitted, self.counted = [], [], []
        self.current_id = None
        self.count_protocol = True
        self.change_epoch_after_count = False
        self.reject_marked = False
        self.tail_stream = None
        self.prompt_tokens = 1900

    async def __call__(self, request):
        self.requests.append(request)
        assert request.headers['X-Roro-Model-Control'] == KEY
        assert 'Origin' not in request.headers and 'cookie' not in request.headers
        path = request.url.path
        if path == '/roro/capabilities':
            value = {'protocol': 'roro-generation-control-v1', 'epoch':
                     'd' * 32 if self.change_epoch_after_count and self.counted else EPOCH,
                     'engine_ready': True}
            if self.count_protocol:
                value['token_count_protocol'] = 'roro-token-count-v1'
            return httpx.Response(200, json=value)
        if path == '/roro/token-count':
            self.counted.append(request)
            return httpx.Response(200, json={'protocol': 'roro-token-count-v1', 'epoch': EPOCH,
                'payload_sha256': hashlib.sha256(request.content).hexdigest(),
                'prompt_tokens': self.prompt_tokens, 'fits_context': self.prompt_tokens + 500 <= 4096})
        if path == '/v1/chat/completions':
            if self.reject_marked and 'X-Roro-Expected-Epoch' in request.headers:
                return httpx.Response(409, json={'error': 'token_count_epoch_changed'})
            self.current_id = request.headers['X-Roro-Generation-ID']
            self.submitted.append(request)
            body = json.loads(request.content)
            if len(self.submitted) == 1:
                return sse(PREFIX, 'length')
            if self.tail_stream is not None:
                return httpx.Response(200, stream=self.tail_stream)
            return sse(body['messages'][-2]['content'][-32:] + 'ss now resolves.', 'stop')
        assert path.startswith('/roro/generations/')
        assert path.rsplit('/', 1)[-1] == self.current_id
        return httpx.Response(200, json={'generation_id': self.current_id, 'epoch': EPOCH,
            'state': 'completed', 'completion_confirmed': True})


async def initial(native, clients, value=None):
    provider = MLXProvider(Settings(_env_file=None, mlx_control_key=KEY), client_scope=clients.mlx)
    value = session() if value is None else value
    assert ''.join([v async for v in provider.stream(value, 'original')]) == PREFIX
    assert provider.metrics['provider_finish_length'] == 1
    assert provider.metrics['provider_control_confirmed'] == 1
    return provider, value


@pytest.mark.asyncio
async def test_tail_uses_counted_frozen_original_body_and_fresh_acknowledged_owner():
    native = Native()
    async with owned_clients(native) as clients:
        provider, value = await initial(native, clients)
        first = json.loads(native.submitted[0].content)
        saved_history = copy.deepcopy(value.messages)
        tail, envelope = await provider.prepare_continuation(PREFIX)
        assert value.messages == saved_history
        # A caller-supplied Session cannot substitute another prompt after count.
        unrelated = session()
        unrelated.messages[-1]['content'] = 'Do not substitute this later session.'
        raw_tail = ''.join([v async for v in tail.stream(unrelated, 'ignored')])
        assert envelope.merge(raw_tail) == PREFIX + 'ss now resolves.'
        marked = native.submitted[1]
        counted = native.counted[0]
        assert marked.content == counted.content == tail._bounded_request.body
        assert json.loads(marked.content)['messages'][:-2] == first['messages']
        assert marked.headers['X-Roro-Payload-SHA256'] == hashlib.sha256(counted.content).hexdigest()
        assert marked.headers['X-Roro-Expected-Epoch'] == EPOCH
        assert marked.headers['X-Roro-Context-Limit'] == '4096'
        assert marked.headers['X-Roro-Generation-ID'] != native.submitted[0].headers['X-Roro-Generation-ID']
        assert all(json.loads(r.content)['temperature'] == .3 and json.loads(r.content)['max_tokens'] == 500
                   for r in native.submitted)
        assert tail.metrics['provider_bounded_prompt_tokens'] == 1900
        assert tail.metrics['provider_terminal_confirmed'] == 1
        assert tail.metrics['provider_control_confirmed'] == 1
        assert all(isinstance(v, (int, float)) for v in tail.metrics.values())


@pytest.mark.asyncio
@pytest.mark.parametrize('verified_terminal', [False, True])
async def test_tail_requires_both_terminal_and_control_confirmation(verified_terminal):
    native = Native()
    async with owned_clients(native) as clients:
        provider, _ = await initial(native, clients)
        provider.metrics['provider_terminal_confirmed' if not verified_terminal else 'provider_control_confirmed'] = 0
        before = len(native.requests)
        with pytest.raises(ContinuationBoundaryError):
            await provider.prepare_continuation(PREFIX)
        assert len(native.requests) == before


@pytest.mark.asyncio
async def test_old_native_protocol_refuses_without_submitting_another_generation():
    native = Native()
    async with owned_clients(native) as clients:
        provider, _ = await initial(native, clients)
        native.count_protocol = False
        with pytest.raises(ContinuationBoundaryError):
            await provider.prepare_continuation(PREFIX)
        assert not native.counted and len(native.submitted) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize('refusal', ['epoch', 'wire'])
async def test_preclaim_changes_are_refused_without_unknown_completion_or_second_work(refusal):
    native = Native()
    async with owned_clients(native) as clients:
        provider, value = await initial(native, clients)
        tail, _ = await provider.prepare_continuation(PREFIX)
        native.change_epoch_after_count = refusal == 'epoch'
        native.reject_marked = refusal == 'wire'
        with pytest.raises(BoundedSubmissionRefused):
            _ = [v async for v in drained_provider_text(tail, value, 'ignored')]
        assert len(native.submitted) == 1
        assert tail._submission_started is False


@pytest.mark.asyncio
async def test_missing_tail_ack_remains_a_drain_failure(monkeypatch):
    native = Native()
    async with owned_clients(native) as clients:
        provider, value = await initial(native, clients)
        tail, _ = await provider.prepare_continuation(PREFIX)
        async def unconfirmed(**kwargs):
            return False
        monkeypatch.setattr(tail, '_wait_control_completion', unconfirmed)
        with pytest.raises(ProviderDrainError):
            _ = [v async for v in drained_provider_text(tail, value, 'ignored')]
        assert tail.metrics['provider_control_confirmed'] == 0


@pytest.mark.asyncio
async def test_post_tail_correction_counts_its_full_ephemeral_context_without_changing_history():
    native = Native()
    async with owned_clients(native) as clients:
        provider, value = await initial(native, clients)
        tail, envelope = await provider.prepare_continuation(PREFIX)
        _ = [v async for v in tail.stream(value, 'ignored')]
        repair = copy.deepcopy(value)
        repair.response_contract_block += '\nEphemeral correction evidence: synthetic rejected joined text.'
        saved = copy.deepcopy(value.messages)
        corrected = await provider.prepare_bounded_correction(repair)
        counted_body = json.loads(corrected._bounded_request.body)
        assert 'Ephemeral correction evidence:' in counted_body['messages'][-1]['content']
        assert value.messages == repair.messages == saved
        assert len(native.counted) == 2 and len(native.submitted) == 2


@pytest.mark.asyncio
@pytest.mark.parametrize('fits', [True, False])
async def test_post_tail_correction_retains_frozen_history_instead_of_retrimming_to_fit(fits):
    native = Native()
    value = session()
    history = [{'role': 'user' if index % 2 == 0 else 'assistant',
                'content': f'Synthetic retained context {index}: ' + 'reference ' * 75}
               for index in range(10)]
    value.messages = history + value.messages
    value.response_contract_block = 'Original synthetic instructions and cited evidence must remain intact.'
    saved = copy.deepcopy(value.messages)
    async with owned_clients(native) as clients:
        provider, _ = await initial(native, clients, value)
        first = json.loads(native.submitted[0].content)
        tail, _ = await provider.prepare_continuation(PREFIX)
        _ = [part async for part in tail.stream(value, 'ignored')]
        repair = copy.deepcopy(value)
        repair.response_contract_block += repair_context('Rejected synthetic joined text: ' + 'detail ' * 600, ())
        legacy_rebuilt = build_messages(repair)
        assert len(first['messages']) > len(legacy_rebuilt)
        assert len(first['messages']) >= 5
        native.prompt_tokens = 1900 if fits else 3597
        if fits:
            corrected = await provider.prepare_bounded_correction(repair)
            # A later caller/session change cannot substitute after exact count.
            later = copy.deepcopy(repair)
            later.messages[-1]['content'] = 'Never substitute this later request.'
            _ = [part async for part in corrected.stream(later, 'ignored')]
            assert native.submitted[-1].content == native.counted[-1].content
        else:
            with pytest.raises(ContinuationBoundaryError):
                await provider.prepare_bounded_correction(repair)
            assert len(native.submitted) == 2
        corrected_body = json.loads(native.counted[-1].content)
        assert corrected_body['messages'][:-1] == first['messages'][:-1]
        assert corrected_body['messages'][-1]['role'] == first['messages'][-1]['role'] == 'user'
        assert corrected_body['messages'][-1]['content'] == (first['messages'][-1]['content'] + '\n\n'
            + repair.response_contract_block[len(value.response_contract_block):])
        assert 'Rejected synthetic joined text:' in corrected_body['messages'][-1]['content']
        assert len(corrected_body['messages']) == len(first['messages'])
        assert value.messages == repair.messages == saved
        assert corrected_body['temperature'] == .3 and corrected_body['max_tokens'] == 500


@pytest.mark.asyncio
@pytest.mark.parametrize('change', ['no_repair', 'changed_original_block', 'missing_frozen_block'])
async def test_post_tail_correction_refuses_unidentifiable_repair_without_count_or_generation(change):
    native = Native()
    value = session()
    value.response_contract_block = 'Original synthetic hard rules.'
    async with owned_clients(native) as clients:
        provider, _ = await initial(native, clients, value)
        repair = copy.deepcopy(value)
        if change == 'changed_original_block':
            repair.response_contract_block = 'Different original task and rules.'
        elif change == 'missing_frozen_block':
            provider._frozen_contract_block = None
            repair.response_contract_block += '\nFocused correction.'
        before = len(native.requests)
        with pytest.raises(ContinuationBoundaryError):
            await provider.prepare_bounded_correction(repair)
        assert len(native.requests) == before


@pytest.mark.asyncio
async def test_stop_tail_waits_for_that_owner_ack_and_actual_stream_end():
    native = Native()
    requested, synchronized, ended = asyncio.Event(), asyncio.Event(), asyncio.Event()
    class Stream(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b'data: {"choices":[{"delta":{"content":"frame"},"finish_reason":null}]}\n\n'
            await synchronized.wait()
            ended.set()
            yield b'data: [DONE]\n\n'
    original_handle = native.__call__
    async def handle(request):
        if '/roro/cancel/' in request.url.path or '/roro/generations/' in request.url.path and native.tail_stream is not None:
            assert request.url.path.rsplit('/', 1)[-1] == native.current_id
            if '/roro/cancel/' in request.url.path:
                requested.set()
            return httpx.Response(200, json={'generation_id': native.current_id, 'epoch': EPOCH,
                'completion_confirmed': synchronized.is_set(), 'state': 'stopped' if synchronized.is_set() else 'stopping'})
        return await original_handle(request)
    async with owned_clients(handle) as clients:
        provider, value = await initial(native, clients)
        tail, _ = await provider.prepare_continuation(PREFIX)
        native.tail_stream = Stream()
        output = drained_provider_text(tail, value, 'ignored')
        assert await anext(output) == 'frame'
        closing = asyncio.create_task(output.aclose())
        await asyncio.wait_for(requested.wait(), 1)
        assert not closing.done() and not ended.is_set()
        synchronized.set()
        await asyncio.wait_for(closing, 1)
        assert ended.is_set()
