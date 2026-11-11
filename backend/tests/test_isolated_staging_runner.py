import importlib.util
from pathlib import Path
import sys
import httpx
import pytest

folder=Path(__file__).resolve().parents[1]/'scripts'
sys.path.insert(0,str(folder))
spec=importlib.util.spec_from_file_location('isolated_runner',folder/'isolated_staging_runner.py')
runner=importlib.util.module_from_spec(spec);spec.loader.exec_module(runner)


def manifest(origin='https://10.20.30.40'):
    return {'environment':'isolated-staging','not_production':True,'operator_authorized':True,'base_url':origin,
        'allowed_profiles':list(runner.PROFILES),'budgets':{'duration_seconds':60,'requests_per_second':1000,
        'concurrent_requests':4,'total_requests':60000,'ai_global_inflight':1,'response_bytes':1024*1024,'request_timeout_seconds':5},
        'accounts':[{'synthetic':True,'label':label,'cookie':'synthetic-cookie','csrf':'synthetic-csrf'} for label in ['A','B']],
        'workloads':{'browse':{'paths':['/']},'authenticated':{'paths':['/api/dj-bot/api/v1/sessions']},
            'media':{'paths':['/api/assets/synthetic'],'active_transfers':1},'ai':{}}}


@pytest.mark.parametrize('origin',['https://roro.example','https://8.8.8.8','https://169.254.169.254','https://192.0.2.1','http://10.1.2.3','https://user@10.1.2.3'])
def test_public_metadata_reserved_dns_http_or_credentials_denied(origin):
    with pytest.raises(ValueError):runner.validate_manifest(manifest(origin),origin,'browse',1,1,1)


@pytest.mark.parametrize('origin',['https://10.1.2.3','https://172.16.0.2','https://192.168.2.1','https://[fd00::123]'])
def test_literal_private_https_authorized(origin):
    assert runner.validate_manifest(manifest(origin),origin,'browse',1,1,1)


def test_manifest_production_tls_budget_and_independent_ai_guards():
    for key,value in [('not_production',False),('operator_authorized',False),('verify_tls',False),('environment','production')]:
        data=manifest();data[key]=value
        with pytest.raises(ValueError):runner.validate_manifest(data,data['base_url'],'browse',1,1,1)
    data=manifest()
    with pytest.raises(ValueError):runner.validate_manifest(data,data['base_url'],'ai',1,1,2)
    with pytest.raises(ValueError):runner.validate_manifest(data,data['base_url'],'browse',120,1,1)
    data['base_url']='http://127.0.0.1:5178'
    with pytest.raises(ValueError):runner.validate_manifest(data,data['base_url'],'browse',1,1,1)
    data['loopback_forward']=True
    assert runner.validate_manifest(data,data['base_url'],'browse',1,1,1)


@pytest.mark.asyncio
async def test_mock_staging_reports_throughput_status_bytes_without_payloads(monkeypatch):
    data=manifest()
    # Test reporting against a deterministic clock, not a 25ms host scheduling
    # race that can expire during client setup on a loaded developer machine.
    ticks = iter(range(10000))
    monkeypatch.setattr(runner.time, 'perf_counter', lambda: next(ticks) * .002)
    def reply(request):return httpx.Response(200,text='synthetic-secret-body')
    report=await runner.run(data,data['base_url'],'browse',1000,.025,40,1,transport=httpx.MockTransport(reply))
    assert report['counts']['finished']>=1 and report['status_counts']['200']>=1
    assert report['observed_bytes_per_second']>0 and report['capacity_verified'] is False
    assert 'synthetic-secret-body' not in str(report)


@pytest.mark.asyncio
async def test_mock_media_checks_actual_range_checksum(monkeypatch):
    import hashlib
    ticks = iter(range(10000))
    monkeypatch.setattr(runner.time, 'perf_counter', lambda: next(ticks) * .002)
    data=manifest();body=b'synthetic-audio'
    data['workloads']['media']['expected_range_sha256']={'/api/assets/synthetic':hashlib.sha256(body).hexdigest()}
    def reply(request):return httpx.Response(206,content=body,headers={'content-range':'bytes 0-14/15'})
    report=await runner.run(data,data['base_url'],'media',5000,.025,40,1,transport=httpx.MockTransport(reply))
    assert report['counts']['ranges_verified']>=1


def test_range_verification_rejects_malformed_or_wrong_offsets():
    assert runner.verified_range('bytes=0-65535','bytes 0-14/15',15,'digest','digest')
    assert not runner.verified_range('bytes=0-65535','bytes0-14/15',15,'digest','digest')
    assert not runner.verified_range('bytes=0-65535','bytes 1-14/15',14,'digest','digest')
    assert not runner.verified_range('bytes=0-65535','bytes 0-14/15',14,'digest','digest')


@pytest.mark.asyncio
async def test_staging_ai_uses_actual_versioned_proxy_route(monkeypatch):
    ticks = iter(range(10000))
    monkeypatch.setattr(runner.time, 'perf_counter', lambda: next(ticks) * .002)
    data=manifest();observed=[]
    def reply(request):
        observed.append(request.url.path)
        assert request.headers['origin']==data['base_url']
        assert 'four lyric lines' in request.content.decode()
        return httpx.Response(200,content=b'{"type":"done"}\n')
    report=await runner.run(data,data['base_url'],'ai',1000,.025,40,1,transport=httpx.MockTransport(reply))
    assert observed and set(observed)=={'/api/dj-bot/api/v1/chat/stream'}
    assert report['synthetic_sessions_for_cleanup'][0]['account_label']=='A'
