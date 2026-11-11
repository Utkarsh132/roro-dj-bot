import importlib.util
from pathlib import Path
import httpx
import pytest

spec = importlib.util.spec_from_file_location('capacity_runner', Path(__file__).resolve().parents[1] / 'scripts/staging_capacity.py')
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)


@pytest.mark.parametrize('url', ['https://roro.example', 'http://127.0.0.1.example', 'http://localhost@roro.example', 'http://127.0.0.1/private', 'file:///tmp/x'])
def test_public_or_ambiguous_targets_are_rejected(url):
    with pytest.raises(ValueError): runner.validate_loopback(url)


def test_stage_plan_separates_sessions_request_rate_media_and_ai():
    plan = runner.workload_plan(50000)
    assert plan['browse_requests_per_second'] == pytest.approx(833.333)
    assert plan['active_media_transfers'] == 5000
    assert plan['continuous_uncached_media_gbps'] == 5
    assert plan['chat_requests_per_second'] == pytest.approx(4.167)
    assert plan['arithmetic_ai_slots_at_assumed_latency'] == 125
    assert plan['capacity_verified'] is False


@pytest.mark.asyncio
async def test_mock_smoke_bounded_no_response_payloads():
    requests = []
    def reply(request):
        requests.append(request)
        return httpx.Response(200, text='synthetic body', headers={'content-type': 'text/html'})
    result = await runner.smoke('http://127.0.0.1:3000','browse',requests=2,rps=4,transport=httpx.MockTransport(reply))
    assert len(requests) == 2 and len(result['requests']) == 2
    assert result['capacity_verified'] is False and 'synthetic body' not in str(result)


@pytest.mark.asyncio
async def test_refuses_accidental_load_and_ai_parallelism():
    with pytest.raises(ValueError): await runner.smoke('http://127.0.0.1:3000','browse',requests=1000)
    with pytest.raises(ValueError): await runner.smoke('http://127.0.0.1:3000','ai',requests=2,concurrency=2,fixture={'synthetic':True})


@pytest.mark.asyncio
async def test_media_success_requires_exact_range_bytes():
    import hashlib
    data = b'a'*65536
    def reply(request):
        assert request.headers['range'] == 'bytes=0-65535'
        return httpx.Response(206,content=data,headers={'content-range':'bytes 0-65535/100000'})
    result = await runner.smoke('http://127.0.0.1:3000','media',requests=1,
        fixture={'synthetic':True,'media_path':'/api/assets/synthetic/content','expected_range_sha256':hashlib.sha256(data).hexdigest()},
        transport=httpx.MockTransport(reply))
    assert result['requests'][0]['byte_range_verified'] is True


@pytest.mark.asyncio
@pytest.mark.parametrize('profile,expected',[('authenticated','/api/dj-bot/api/v1/auth/me'),('ai','/api/dj-bot/api/v1/chat/stream')])
async def test_actual_website_proxy_api_version_routes(profile,expected):
    observed=[]
    def reply(request):
        observed.append(request.url.path)
        assert request.headers['origin']=='http://127.0.0.1:3000'
        return httpx.Response(200,content=b'{"type":"done"}\n')
    await runner.smoke('http://127.0.0.1:3000',profile,requests=1,fixture={'synthetic':True},transport=httpx.MockTransport(reply))
    assert observed==[expected]
