"""Measurement boundaries for the bounded local readiness capture."""
import importlib.util
import json
from pathlib import Path

import httpx
import pytest

spec = importlib.util.spec_from_file_location('readiness_benchmark', Path(__file__).parents[1] / 'scripts/beta_readiness_benchmark.py')
b = importlib.util.module_from_spec(spec)
spec.loader.exec_module(b)


@pytest.mark.asyncio
@pytest.mark.parametrize('buffered', [True, False])
async def test_receipts_distinguish_provisional_from_accepted_text(buffered):
    reply = 'Synthetic accepted title'
    events = [dict(type='status', stage='generating'), dict(type='delta', text=reply),
              dict(type='done', response=dict(reply=reply, quality=dict(buffered=buffered, retry_count=1), performance=dict(correction_ms=12), sources=[]))]
    def handler(request):
        if request.method == 'POST':
            return httpx.Response(200, content='\n'.join(json.dumps(e) for e in events))
        return httpx.Response(200, json=dict(messages=[dict(role='user', content='Synthetic task'), dict(role='assistant', content=reply)]))
    async with httpx.AsyncClient(base_url=b.WEBSITE, transport=httpx.MockTransport(handler)) as client:
        row = await b.capture(client, 'creative', 'Synthetic task', 'synthetic-session', 'idle')
    assert row['accepted_text_restored']
    assert row['first_progress_event_ms'] <= row['first_provisional_delta_ms'] <= row['completion_event_ms']
    assert row['first_accepted_text_ms'] == (row['first_provisional_delta_ms'] if buffered else row['completion_event_ms'])


@pytest.mark.asyncio
async def test_truncated_stream_is_not_accepted_or_read_back():
    requests = []
    def handler(request):
        requests.append(request.method)
        return httpx.Response(200, content=json.dumps(dict(type='delta', text='Synthetic partial')))
    async with httpx.AsyncClient(base_url=b.WEBSITE, transport=httpx.MockTransport(handler)) as client:
        row = await b.capture(client, 'creative', 'Synthetic task', 'synthetic-session', 'idle')
    assert row['error_code'] == 'missing_completion'
    assert row['first_accepted_text_ms'] is None
    assert requests == ['POST']


@pytest.mark.asyncio
async def test_followup_receives_same_bounded_controlled_load(monkeypatch):
    observed = []
    async def load(stop):
        await stop.wait()
        observed.append('stopped')
        return [dict(status=200, ms=1)]
    async def capture(*args):
        observed.append(args[1])
        return dict(case=args[1])
    monkeypatch.setattr(b, 'controlled_probe_load', load)
    monkeypatch.setattr(b, 'capture', capture)
    result = await b.capture_with_conditions(None, 'followup', 'Synthetic revision', 'synthetic-session', 'controlled')
    assert observed == ['followup', 'stopped']
    assert result['controlled_load'] == [dict(status=200, ms=1)]


def test_failed_samples_stay_in_denominator_and_small_sample_p95_is_max():
    rows = [dict(case='creative', accepted_text_restored=True, first_progress_event_ms=1, first_accepted_text_ms=x, completion_ms=x+1, quality=dict(retry_count=0)) for x in [10, 20, 30]]
    rows.append(dict(case='creative', error_code='synthetic_failure'))
    result = b.summarize(rows)['creative']
    assert (result['samples'], result['accepted'], result['errors']) == (4, 3, 1)
    assert result['first_accepted_text_ms'] == dict(p50=20, p95=30, worst=30)


def test_safe_acceptance_evidence_has_hashes_counts_and_status_only():
    response = httpx.Response(200, json=dict(reply='Synthetic text', password='must not appear', csrf_token='must not appear', messages=[dict(role='assistant', content='Synthetic text')]))
    result = b.response_evidence(response)
    assert result['message_count'] == 1 and result['message_roles'] == ['assistant']
    assert 'Synthetic text' not in json.dumps(result) and 'must not appear' not in json.dumps(result)
    assert len(result['reply_sha256']) == 64
