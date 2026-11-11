import importlib.util
import json
from pathlib import Path

import httpx
import pytest

spec = importlib.util.spec_from_file_location('small_server', Path(__file__).resolve().parents[1] / 'scripts/small_server_fixture.py')
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)
IMAGE = 'sha256:' + 'a' * 64


def test_default_plan_never_executes_and_separates_ai_and_disk_limit():
    result = runner.plan()
    assert result['scope'] == 'plan_only_no_network'
    assert result['total_cpu_quota'] == 1
    assert result['total_memory_mib'] + result['host_proxy_allowance_mib'] == 2048
    assert result['capacity_verified'] is False and result['limits']['ai_requests'] == 0
    assert any('not an emulated 70-GB' in value for value in result['limitations'])


@pytest.mark.parametrize('image', ['roro-app:local', 'https://roro.example/image', 'sha256:' + 'a' * 63, '', 'sha256:' + 'A' * 64])
def test_tags_public_registry_and_malformed_image_ids_refused_before_runtime(image):
    with pytest.raises(ValueError): runner.validate_execution(image, IMAGE, IMAGE, 12, 10, 2, 1)


@pytest.mark.parametrize('duration,requests,rps,workers', [(61, 10, 2, 1), (12, 21, 2, 1), (12, 10, 5, 1), (12, 20, 1, 1), (12, 10, 2, 4)])
def test_local_load_and_worker_budgets_cannot_be_bypassed(duration, requests, rps, workers):
    with pytest.raises(ValueError): runner.validate_execution(IMAGE, IMAGE, IMAGE, duration, requests, rps, workers)


def test_refuses_remote_docker_even_with_local_context(monkeypatch):
    monkeypatch.setenv('DOCKER_HOST', 'ssh://remote.example')
    called = []
    def docker(*args):
        called.append(args)
        return 'unix:///tmp/local-docker.sock'
    monkeypatch.setattr(runner, 'docker', docker)
    with pytest.raises(ValueError): runner.verify_local_daemon()
    assert len(called) == 1 and called[0][0] == 'context'


def test_cached_runtime_has_exact_limits_no_host_data_mounts_or_public_ports(tmp_path, monkeypatch):
    calls = []
    monkeypatch.setattr(runner, 'docker', lambda *args, **kw: calls.append(args) or 'synthetic-container')
    fixture = runner.Fixture(tmp_path, {'app': IMAGE, 'postgres': IMAGE, 'redis': IMAGE}, 1)
    fixture.create('app', ['node', 'server'], ports=True)
    command = calls[-1]
    assert '--pull=never' in command and '127.0.0.1::3000' in command
    assert command[command.index('--cpus') + 1] == '0.35'
    assert command[command.index('--memory') + 1] == '640m'
    assert command[command.index('--memory-swap') + 1] == '640m'
    assert command[command.index('--network') + 1] == fixture.network
    assert all('/Users/' not in arg for arg in command if '/app/.storage' in arg)
    assert 'build' not in command and 'pull' not in command


def test_database_startup_waits_for_tcp_not_temporary_unix_socket_server(tmp_path, monkeypatch):
    fixture = runner.Fixture(tmp_path, {'app': IMAGE, 'postgres': IMAGE, 'redis': IMAGE}, 1)
    readiness, created = [], []
    def docker(*args, **kwargs):
        if args[:2] == ('image', 'inspect'): return json.dumps([{'Os': 'linux'}])
        if 'pg_isready' in args:
            readiness.append((args, kwargs))
            # PostgreSQL's initialization server is already available through
            # its Unix socket; only its final server will accept TCP.
            if '-h' not in args: return 'accepting temporary Unix-socket connections'
            if len(readiness) == 1: raise RuntimeError('TCP listener is not ready.')
            return 'accepting final TCP connections'
        if args[:2] == ('container', 'inspect'): return json.dumps([{'State': {'ExitCode': 0}}])
        return ''
    def create(service, command=(), **kwargs):
        if service == 'app' and 'migrate' in command:
            assert len(readiness) == 2
        fixture.containers[service] = 'synthetic-' + service
        created.append(service)
        return fixture.containers[service]
    monkeypatch.setattr(runner, 'docker', docker)
    monkeypatch.setattr(runner.time, 'sleep', lambda _: None)
    monkeypatch.setattr(fixture, 'create', create)
    fixture.initialize()
    assert len(readiness) == 2 and created == ['postgres', 'redis', 'app', 'app']
    assert all(args[args.index('-h') + 1] == '127.0.0.1' and kwargs['timeout'] == 5 for args, kwargs in readiness)


def test_cleanup_rechecks_exact_ownership_and_never_prunes(monkeypatch):
    calls = []
    def docker(*args):
        calls.append(args)
        return json.dumps([{'Config': {'Labels': {runner.LABEL: 'another-run'}}}])
    monkeypatch.setattr(runner, 'docker', docker)
    with pytest.raises(ValueError): runner.safe_cleanup('container', 'synthetic', 'owned-run')
    assert calls == [('container', 'inspect', 'synthetic')]
    calls.clear()
    monkeypatch.setattr(runner, 'docker', lambda *args: calls.append(args) or json.dumps([{'Labels': {runner.LABEL: 'owned-run'}}]))
    runner.safe_cleanup('volume', 'synthetic', 'owned-run')
    assert calls[-1] == ('volume', 'rm', 'synthetic') and all('prune' not in call for call in calls)


def test_verifies_internal_network_actual_swap_pid_and_cpu_enforcement(tmp_path, monkeypatch):
    fixture = runner.Fixture(tmp_path, {'app': IMAGE}, 1)
    fixture.containers['app'] = 'synthetic'
    settings = {'NanoCpus': 350_000_000, 'Memory': 640 * 1024**2, 'MemorySwap': 640 * 1024**2, 'PidsLimit': 128}
    def docker(*args):
        if args[0] == 'network': return json.dumps([{'Internal': True}])
        return json.dumps([{'HostConfig': settings, 'NetworkSettings': {'Networks': {fixture.network: {}}}, 'Mounts': []}])
    monkeypatch.setattr(runner, 'docker', docker)
    assert fixture.verify_limits()['app']['cpu_quota'] == .35
    settings['MemorySwap'] = -1
    with pytest.raises(ValueError): fixture.verify_limits()


@pytest.mark.asyncio
async def test_http_smoke_bounds_body_and_does_not_retain_private_payload_or_redirect(monkeypatch):
    observed = []
    def reply(request):
        observed.append(request)
        return httpx.Response(200, content=b'synthetic-private-content' * 30_000)
    result = await runner.bounded_requests('http://127.0.0.1:54321', 1, 1, 5, transport=httpx.MockTransport(reply))
    assert result['requests'][0]['body_limited']
    assert 'synthetic-private-content' not in str(result)
    assert observed[0].url.host == '127.0.0.1'
    with pytest.raises(ValueError): await runner.bounded_requests('http://localhost:54321', 1, 1, 5)


@pytest.mark.parametrize('value,expected', [('10MiB', 10*1024**2), ('1.5GiB', int(1.5*1024**3)), ('3.2MB', 3_200_000), ('bad', None)])
def test_docker_memory_units_do_not_confuse_decimal_and_binary(value, expected):
    assert runner.parsed_bytes(value) == expected


@pytest.fixture
def audio_runner(monkeypatch):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1] / 'scripts'))
    audio_spec = importlib.util.spec_from_file_location('audio_acceptance',
        Path(__file__).resolve().parents[1] / 'scripts/audio_worker_acceptance.py')
    module = importlib.util.module_from_spec(audio_spec)
    audio_spec.loader.exec_module(module)
    return module


def test_audio_plan_keeps_ai_and_generator_outside_service_budget(audio_runner):
    result = audio_runner.plan()
    assert result['scope'] == 'plan_only_no_network_audio_acceptance'
    assert result['limits']['ai_requests'] == 0
    assert result['limits']['synthetic_audio_jobs'] == 6
    assert result['limits']['observation_seconds'] == 900
    assert result['total_cpu_quota'] == 1
    assert result['total_memory_mib'] == 1440
    assert result['generator_outside_service_budget']['memory_mib'] == 96
    assert not any('shares its quota' in value for value in result['limitations'])


@pytest.mark.parametrize('load,free,pages,reason', [
    ((8, 4, 2), 39, 0, 'shared_host_load'),
    ((2, 2, 2), 10, 0, 'memory_pressure'),
    ((2, 2, 2), 39, 4000, 'active_swap'),
])
def test_audio_preflight_refuses_actual_host_pressure_without_container_creation(audio_runner, monkeypatch, load, free, pages, reason):
    samples = iter([{'page_bytes': 16384, 'Swapins': 0, 'Swapouts': 0},
        {'page_bytes': 16384, 'Swapins': pages, 'Swapouts': 0}])
    monkeypatch.setattr(audio_runner, 'vm_counters', lambda: next(samples))
    monkeypatch.setattr(audio_runner.sys, 'platform', 'darwin')
    monkeypatch.setattr(audio_runner.os, 'cpu_count', lambda: 10)
    monkeypatch.setattr(audio_runner.os, 'getloadavg', lambda: load)
    times = iter([100, 110])
    monkeypatch.setattr(audio_runner.time, 'monotonic', lambda: next(times))
    monkeypatch.setattr(audio_runner.time, 'sleep', lambda _: None)
    monkeypatch.setattr(audio_runner, 'command_numbers', lambda _: f'System-wide memory free percentage: {free}%')
    result = audio_runner.host_preflight()
    assert not result['safe_for_one_bounded_approximation']
    assert any(reason in value for value in result['refusal_reasons'])


def test_audio_worker_start_log_alone_does_not_prove_real_queue_readiness(audio_runner, tmp_path, monkeypatch):
    fixture = audio_runner.AudioFixture(tmp_path, {'app': IMAGE}, 1)
    fixture.containers['worker'] = 'synthetic'
    monkeypatch.setattr(audio_runner, 'docker', lambda *args, **kw: '[worker] starting\nplaceholders: []'
        if args[0] == 'logs' else json.dumps([{'State': {'Running': True}}]))
    monkeypatch.setattr(fixture, 'sql', lambda _: {'polled': False})
    assert not fixture.worker_poll_ready()
    monkeypatch.setattr(fixture, 'sql', lambda _: {'polled': True})
    assert fixture.worker_poll_ready()


def test_audio_generator_has_no_credentials_volumes_ports_or_service_budget(audio_runner, tmp_path, monkeypatch):
    fixture = audio_runner.AudioFixture(tmp_path, {'app': IMAGE}, 1)
    calls = []
    def docker(*args, **kw):
        calls.append(args)
        if args[:2] == ('container', 'inspect'):
            return json.dumps([{'HostConfig': {'PortBindings': {}, 'NanoCpus': 200_000_000,
                'Memory': 96 * 1024**2, 'MemorySwap': 96 * 1024**2, 'PidsLimit': 32}, 'Mounts': [],
                'NetworkSettings': {'Networks': {fixture.network: {}}},
                'Config': {'Env': ['NODE_ENV=production']}}])
        return 'synthetic-generator'
    monkeypatch.setattr(audio_runner, 'docker', docker)
    fixture.create_generator()
    assert fixture.generator_limits['outside_service_envelope']
    assert not fixture.generator_limits['has_application_secrets']
    run = calls[0]
    assert '--pull=never' in run and '--env-file' not in run and '-p' not in run and '-v' not in run
    assert 'generator' not in fixture.containers


@pytest.mark.asyncio
async def test_audio_terminal_failure_does_not_turn_into_success_or_unbounded_retry(audio_runner, tmp_path, monkeypatch):
    fixture = audio_runner.AudioFixture(tmp_path, {'app': IMAGE}, 1)
    monkeypatch.setattr(fixture, 'job_snapshot', lambda: [{'id': 'own-synthetic', 'status': 'DEAD', 'attempts': 5}])
    result = await audio_runner.wait_jobs(fixture, ['own-synthetic'], audio_runner.time.monotonic() + 5)
    assert not result['completed'] and result['failure_category'] == 'terminal_dead_letter'


def test_audio_job_timings_distinguish_queue_wait_processing_and_retry_wall_time(audio_runner):
    row = {'id': 'synthetic', 'attempts': 2, 'status': 'SUCCEEDED',
        'createdAt': '2026-10-14T10:00:00+00:00', 'startedAt': '2026-10-14T10:05:10+00:00',
        'finishedAt': '2026-10-14T10:05:20+00:00'}
    result = audio_runner.job_timings([row])[0]
    assert result['final_attempt_queue_wait_ms'] == 310_000
    assert result['final_attempt_processing_ms'] == 10_000
    assert result['total_queue_to_finish_ms'] == 320_000


def test_audio_cleanup_discovers_only_exact_run_label_after_lost_create_ack(audio_runner, tmp_path, monkeypatch):
    fixture = audio_runner.AudioFixture(tmp_path, {'app': IMAGE}, 1)
    calls = []
    def docker(*args, **kw):
        calls.append(args)
        return 'own-unacknowledged-container' if args[0] == 'container' else ''
    monkeypatch.setattr(audio_runner, 'docker', docker)
    captured = []
    monkeypatch.setattr(audio_runner.Fixture, 'cleanup', lambda self: captured.extend(self.resources) or [])
    assert fixture.cleanup() == []
    assert captured == [('container', 'own-unacknowledged-container')]
    assert all(call[-2:] == ('--filter', 'label=' + audio_runner.LABEL + '=' + fixture.run_id) for call in calls)
