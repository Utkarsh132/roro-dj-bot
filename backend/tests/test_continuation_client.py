"""Exact-count client protocol tests with isolated HTTPX transport; no model."""
import asyncio
import hashlib
import json

import httpx
import pytest

from app.services.completion_recovery import ContinuationBoundaryError, ContinuationEnvelope
from app.services.continuation_client import count_bounded_request

EPOCH = 'a' * 32
CONTROL = {'X-Roro-Model-Control': 'synthetic-local-test-key'}


def body():
    wire = ContinuationEnvelope.freeze([
        {'role': 'system', 'content': 'Existing fixed core.'},
        {'role': 'user', 'content': 'Original synthetic task and instructions.'},
    ], 'An unfinished wor').messages()
    return dict(model='default_model', messages=wire, stream=True,
                temperature=.3, max_tokens=500, stream_options={'include_usage': True})


def capabilities(**change):
    return dict(protocol='roro-generation-control-v1', epoch=EPOCH, engine_ready=True,
                token_count_protocol='roro-token-count-v1', **change)


def counted(request, **change):
    result = dict(protocol='roro-token-count-v1', epoch=EPOCH,
        payload_sha256=hashlib.sha256(request.content).hexdigest(), prompt_tokens=1900, fits_context=True)
    result.update(change)
    return result


@pytest.mark.asyncio
async def test_exact_frozen_body_and_same_epoch_are_bound_without_any_generation():
    requests = []
    async def transport(request):
        requests.append(request)
        assert request.headers['X-Roro-Model-Control'] == CONTROL['X-Roro-Model-Control']
        assert 'Origin' not in request.headers
        if request.url.path == '/roro/capabilities':
            assert request.method == 'GET'
            return httpx.Response(200, json=capabilities())
        assert request.url.path == '/roro/token-count' and request.method == 'POST'
        assert request.headers['X-Roro-Expected-Epoch'] == EPOCH
        assert json.loads(request.content) == body()
        return httpx.Response(200, json=counted(request))
    async with httpx.AsyncClient(transport=httpx.MockTransport(transport), trust_env=False) as client:
        prepared = await count_bounded_request(client, 'http://native.invalid', CONTROL, EPOCH, body())
    assert len(requests) == 2
    assert prepared.body == requests[-1].content
    assert prepared.prompt_tokens == 1900
    assert prepared.headers() == {'X-Roro-Expected-Epoch': EPOCH,
        'X-Roro-Payload-SHA256': hashlib.sha256(prepared.body).hexdigest(),
        'X-Roro-Context-Limit': '4096', 'Content-Type': 'application/json'}


@pytest.mark.asyncio
@pytest.mark.parametrize('change', [
    {'protocol': 'other'}, {'epoch': 'b' * 32}, {'engine_ready': False},
    {'token_count_protocol': None}, {'token_count_protocol': 'approximate-count'},
])
async def test_capability_or_epoch_failure_never_submits_even_a_count(change):
    requests = []
    async def transport(request):
        requests.append(request)
        result = capabilities()
        result.update(change)
        return httpx.Response(200, json=result)
    async with httpx.AsyncClient(transport=httpx.MockTransport(transport), trust_env=False) as client:
        with pytest.raises(ContinuationBoundaryError):
            await count_bounded_request(client, 'http://native.invalid', CONTROL, EPOCH, body())
    assert [r.url.path for r in requests] == ['/roro/capabilities']


@pytest.mark.asyncio
@pytest.mark.parametrize('change', [
    {'protocol': 'other'}, {'epoch': 'b' * 32}, {'payload_sha256': '0' * 64},
    {'prompt_tokens': True}, {'prompt_tokens': -1}, {'prompt_tokens': 1.5},
    {'prompt_tokens': 3597, 'fits_context': False}, {'prompt_tokens': 3597, 'fits_context': True},
    {'fits_context': 1}, {'extra': 'unreviewed field'},
])
async def test_count_mismatch_or_context_overflow_cannot_authorize_work(change):
    async def transport(request):
        if request.url.path.endswith('capabilities'):
            return httpx.Response(200, json=capabilities())
        return httpx.Response(200, json=counted(request, **change))
    async with httpx.AsyncClient(transport=httpx.MockTransport(transport), trust_env=False) as client:
        with pytest.raises(ContinuationBoundaryError):
            await count_bounded_request(client, 'http://native.invalid', CONTROL, EPOCH, body())


@pytest.mark.asyncio
async def test_exact_context_ceiling_is_inclusive():
    async def transport(request):
        return httpx.Response(200, json=capabilities() if request.url.path.endswith('capabilities')
            else counted(request, prompt_tokens=3596))
    async with httpx.AsyncClient(transport=httpx.MockTransport(transport), trust_env=False) as client:
        assert (await count_bounded_request(client, 'http://native.invalid', CONTROL, EPOCH, body())).prompt_tokens == 3596


@pytest.mark.asyncio
@pytest.mark.parametrize('stage', ['capabilities', 'token-count'])
async def test_count_transport_failure_is_content_free_and_does_not_generate(stage):
    async def transport(request):
        if request.url.path.endswith(stage):
            raise httpx.ReadError('Synthetic private echoed content', request=request)
        return httpx.Response(200, json=capabilities())
    async with httpx.AsyncClient(transport=httpx.MockTransport(transport), trust_env=False) as client:
        with pytest.raises(ContinuationBoundaryError) as error:
            await count_bounded_request(client, 'http://native.invalid', CONTROL, EPOCH, body())
    assert 'private echoed' not in str(error.value)


@pytest.mark.asyncio
async def test_cancellation_during_count_propagates_without_generation():
    entered = asyncio.Event()
    paths = []
    async def transport(request):
        paths.append(request.url.path)
        if request.url.path.endswith('capabilities'):
            return httpx.Response(200, json=capabilities())
        entered.set()
        await asyncio.Future()
    async with httpx.AsyncClient(transport=httpx.MockTransport(transport), trust_env=False) as client:
        task = asyncio.create_task(count_bounded_request(client, 'http://native.invalid', CONTROL, EPOCH, body()))
        await asyncio.wait_for(entered.wait(), 1)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    assert paths == ['/roro/capabilities', '/roro/token-count']


@pytest.mark.asyncio
@pytest.mark.parametrize('raw', [
    b'{' + b' ' * 3000 + b'}',
    b'{"epoch":"a","epoch":"b"}',
    b'not-json',
])
async def test_private_response_is_bounded_and_unambiguous_before_use(raw):
    paths = []
    async def transport(request):
        paths.append(request.url.path)
        return httpx.Response(200, content=raw)
    async with httpx.AsyncClient(transport=httpx.MockTransport(transport), trust_env=False) as client:
        with pytest.raises(ContinuationBoundaryError):
            await count_bounded_request(client, 'http://native.invalid', CONTROL, EPOCH, body())
    assert paths == ['/roro/capabilities']
