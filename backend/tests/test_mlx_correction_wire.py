"""Correction transport regressions; controlled HTTP only, no real model work."""
import copy
import json

import pytest

from conftest import isolated_api_storage
from app.config import Settings
from app.services.chat import MLXProvider
from app.services.completion_recovery import ContinuationBoundaryError
from app.services.response_contract import repair_context, Violation
from test_mlx_bounded_requests import Native, KEY, session, sse
from test_pooled_provider_control import owned_clients


class CompleteNative(Native):
    async def __call__(self, request):
        response = await super().__call__(request)
        if request.url.path == '/v1/chat/completions' and response.status_code == 200:
            return sse('Rejected synthetic assertion.' if len(self.submitted) == 1
                       else 'Corrected complete synthetic answer.', 'stop')
        return response


async def completed_initial(native, clients, value=None):
    value = session() if value is None else value
    value.response_contract_block = 'Original instructions and evidence remain intact.'
    provider = MLXProvider(Settings(_env_file=None, mlx_control_key=KEY,
        mlx_url='http://127.0.0.1:9'), client_scope=clients.mlx)
    assert ''.join([part async for part in provider.stream(value, 'original')]) == 'Rejected synthetic assertion.'
    assert provider.metrics['provider_terminal_confirmed'] == 1
    assert provider.metrics['provider_control_completed'] == 1
    return provider, value


def correction_session(value, detail='Rejected synthetic assertion.'):
    repair = copy.deepcopy(value)
    suffix = repair_context(detail, (Violation('synthetic_rule', 'Preserve the original task.', 'synthetic violation'),))
    repair.response_contract_block += suffix
    return repair, suffix


@pytest.mark.asyncio
@pytest.mark.parametrize('bounded', [False, True])
async def test_correction_uses_frozen_original_wire_then_ephemeral_suffix_without_rebuild(monkeypatch, bounded):
    import app.services.chat as module
    native = CompleteNative()
    value = session()
    value.messages = [{'role': 'user', 'content': 'Synthetic retained context.'},
                      {'role': 'assistant', 'content': 'Synthetic retained answer.'}] + value.messages
    async with owned_clients(native) as clients:
        provider, value = await completed_initial(native, clients, value)
        first = json.loads(native.submitted[0].content)
        saved = copy.deepcopy(value.messages)
        repair, suffix = correction_session(value)
        def no_rebuild(_session):
            raise AssertionError('Correction reapplied the context-selection heuristic')
        monkeypatch.setattr(module, 'build_messages', no_rebuild)
        corrected = await provider.prepare_correction(repair, bounded=bounded)
        later = copy.deepcopy(repair)
        later.messages[-1]['content'] = 'Do not substitute a later caller task.'
        assert ''.join([part async for part in corrected.stream(later, 'ignored')]) == 'Corrected complete synthetic answer.'
        wire = json.loads(native.submitted[-1].content)
        assert wire['messages'][:-1] == first['messages'][:-1]
        assert wire['messages'][-1]['role'] == 'user'
        assert wire['messages'][-1]['content'] == first['messages'][-1]['content'] + '\n\n' + suffix
        assert wire['messages'][-1]['content'].endswith('not a copy of the rejected claim.')
        assert wire['temperature'] == .3 and wire['max_tokens'] == 500
        assert provider._frozen_payload == first and value.messages == repair.messages == saved
        assert len(native.submitted) == 2
        assert native.submitted[0].headers['X-Roro-Generation-ID'] != native.submitted[1].headers['X-Roro-Generation-ID']
        if bounded:
            assert len(native.counted) == 1
            assert native.counted[0].content == native.submitted[-1].content == corrected._bounded_request.body
            assert corrected.metrics['provider_bounded_context_checked'] == 1
        else:
            assert not native.counted and corrected._bounded_request is None
        assert corrected.metrics['provider_control_completed'] == 1


@pytest.mark.asyncio
async def test_bounded_correction_overflow_refuses_without_dropping_original_material():
    native = CompleteNative()
    async with owned_clients(native) as clients:
        provider, value = await completed_initial(native, clients)
        first = json.loads(native.submitted[0].content)
        repair, suffix = correction_session(value)
        native.prompt_tokens = 3597  # existing4096total envelope includes500reserve
        with pytest.raises(ContinuationBoundaryError):
            await provider.prepare_correction(repair, bounded=True)
        assert len(native.submitted) == 1 and len(native.counted) == 1
        counted = json.loads(native.counted[0].content)
        assert counted['messages'][:-1] == first['messages'][:-1]
        assert counted['messages'][-1]['content'] == first['messages'][-1]['content'] + '\n\n' + suffix


@pytest.mark.asyncio
async def test_legacy_character_overflow_refuses_without_retrimming_or_generation():
    native = CompleteNative()
    async with owned_clients(native) as clients:
        provider, value = await completed_initial(native, clients)
        repair, _ = correction_session(value, 'Synthetic rejection ' + 'detail ' * 2500)
        before = len(native.requests)
        with pytest.raises(ContinuationBoundaryError):
            await provider.prepare_correction(repair, bounded=False)
        assert len(native.requests) == before and len(native.submitted) == 1 and not native.counted


@pytest.mark.asyncio
@pytest.mark.parametrize('missing', ['provider_terminal_confirmed', 'provider_control_confirmed', 'provider_control_completed'])
@pytest.mark.parametrize('bounded', [False, True])
async def test_every_correction_requires_verified_predecessor_before_any_next_work(missing, bounded):
    native = CompleteNative()
    async with owned_clients(native) as clients:
        provider, value = await completed_initial(native, clients)
        repair, _ = correction_session(value)
        provider.metrics[missing] = 0
        before = len(native.requests)
        with pytest.raises(ContinuationBoundaryError):
            await provider.prepare_correction(repair, bounded=bounded)
        assert len(native.requests) == before and len(native.submitted) == 1


@pytest.mark.asyncio
async def test_existing_bounded_correction_entry_point_delegates_to_same_suffix_wire():
    native = CompleteNative()
    async with owned_clients(native) as clients:
        provider, value = await completed_initial(native, clients)
        repair, suffix = correction_session(value)
        child = await provider.prepare_bounded_correction(repair)
        counted = json.loads(child._bounded_request.body)
        first = json.loads(native.submitted[0].content)
        assert counted['messages'][-1]['content'] == first['messages'][-1]['content'] + '\n\n' + suffix
        assert len(native.submitted) == 1 and len(native.counted) == 1
