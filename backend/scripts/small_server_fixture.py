#!/usr/bin/env python3
"""Bounded, disposable local Docker fixture; never a production capacity test.

Default is a no-network plan. Execution accepts cached image IDs only and creates
fresh labelled resources on an internal network. Per-container quotas sum to one
CPU and 1,440 MiB. This is an allocated-budget approximation, not a 2-GiB VM.
AI inference and the user's existing data/services are excluded.
"""
import argparse
import asyncio
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import tempfile
import time
from uuid import uuid4

import httpx

LABEL = 'roro.small-server.audit'
BUDGETS = {
    'app': {'cpu': .35, 'memory_mib': 640, 'pids': 128},
    'worker': {'cpu': .30, 'memory_mib': 320, 'pids': 128},
    'postgres': {'cpu': .30, 'memory_mib': 384, 'pids': 128},
    'redis': {'cpu': .05, 'memory_mib': 96, 'pids': 32},
}
MAX_REQUESTS = 20
MAX_RESPONSE_BYTES = 512 * 1024
MAX_WORKLOAD_SECONDS = 60
IMAGE_ID = re.compile(r'^sha256:[a-f0-9]{64}$')


def plan():
    return {'scope': 'plan_only_no_network', 'capacity_verified': False,
        'baseline_user_provided': {'cpu': 1, 'ram_gb': 2, 'disk_gb': 70},
        'ram_gib_assumed_for_budget': 2,
        'container_budgets': BUDGETS,
        'total_cpu_quota': round(sum(item['cpu'] for item in BUDGETS.values()), 2),
        'total_memory_mib': sum(item['memory_mib'] for item in BUDGETS.values()),
        'host_proxy_allowance_mib': 608,
        'limits': {'requests_per_phase': MAX_REQUESTS, 'concurrent_requests': 2,
            'requests_per_second': 4, 'phase_seconds': MAX_WORKLOAD_SECONDS,
            'response_bytes': MAX_RESPONSE_BYTES, 'synthetic_audio_seconds': 320,
            'synthetic_accounts': 2, 'synthetic_audio_jobs': 2, 'ai_requests': 0},
        'limitations': ['Per-service quotas cannot borrow idle CPU and omit host/proxy cost.',
            'Bounded HTTP generation uses app-container loopback and shares its quota; no edge-network cost is measured.',
            'RAM budget uses 2 GiB arithmetic; confirm actual bytes rather than infer units from 2 GB.',
            'Docker Desktop ARM/Linux is not the production machine or network.',
            'Disk is fresh bounded fixture data, not an emulated 70-GB volume.',
            'No CDN, external payment/email, physical mobile browser or AI inference is tested.']}


def validate_execution(app_image, postgres_image, redis_image, duration, requests, rps, worker_concurrency):
    if any(not IMAGE_ID.fullmatch(value or '') for value in (app_image, postgres_image, redis_image)):
        raise ValueError('Use three exact locally cached sha256 image IDs; tags, registries and auto-pulls are denied.')
    if not 5 <= duration <= MAX_WORKLOAD_SECONDS or not 1 <= requests <= MAX_REQUESTS or not 0 < rps <= 4:
        raise ValueError('Small-server workload exceeds the bounded local budget.')
    if (requests - 1) / rps > duration or worker_concurrency not in (1, 2):
        raise ValueError('Request schedule must fit the phase; worker concurrency is one or two.')
    if sum(item['cpu'] for item in BUDGETS.values()) > 1.001 or sum(item['memory_mib'] for item in BUDGETS.values()) > 1536:
        raise ValueError('Resource envelopes exceed the approved small-server fixture.')


def docker(*arguments, timeout=30):
    result = subprocess.run(['docker', *arguments], capture_output=True, text=True, timeout=timeout)
    if result.returncode:
        # Neither command arguments (which can identify protected env files) nor
        # Docker stderr are included in the public evidence.
        raise RuntimeError(f'Docker {arguments[0] if arguments else "command"} failed with exit {result.returncode}.')
    return result.stdout.strip()


def verify_local_daemon():
    endpoint = docker('context', 'inspect', '--format', '{{.Endpoints.docker.Host}}')
    host_override = os.environ.get('DOCKER_HOST')
    if not endpoint.startswith('unix://') or (host_override and not host_override.startswith('unix://')):
        raise ValueError('Only the local Docker Unix socket is authorized.')
    info = json.loads(docker('info', '--format', '{{json .}}'))
    if info.get('OSType') != 'linux' or not all(info.get(key) for key in ('MemoryLimit', 'CpuCfsQuota', 'PidsLimit')):
        raise ValueError('The local Linux daemon must enforce memory, CPU and PID limits.')
    return {key: info.get(key) for key in ('ServerVersion', 'CgroupVersion', 'CgroupDriver', 'Architecture', 'NCPU', 'MemTotal')}


def safe_cleanup(kind, resource, run_id):
    details = json.loads(docker(kind, 'inspect', resource))[0]
    labels = details.get('Labels') or details.get('Config', {}).get('Labels') or {}
    if labels.get(LABEL) != run_id:
        raise ValueError('Refusing to remove a resource not owned by this exact fixture run.')
    if kind == 'container': docker('container', 'rm', '-f', resource)
    else: docker(kind, 'rm', resource)


def parsed_bytes(value):
    match = re.fullmatch(r'\s*([\d.]+)\s*(B|kB|KB|KiB|MB|MiB|GB|GiB)\s*', value)
    if not match: return None
    factors = {'B': 1, 'kB': 1000, 'KB': 1000, 'KiB': 1024, 'MB': 1_000_000,
        'MiB': 1024 ** 2, 'GB': 1_000_000_000, 'GiB': 1024 ** 3}
    return round(float(match[1]) * factors[match[2]])


async def bounded_requests(origin, requests, rps, duration, transport=None):
    if not re.fullmatch(r'http://127\.0\.0\.1:\d+', origin):
        raise ValueError('HTTP requests must use the dynamically published fixture loopback port.')
    if not 1 <= requests <= MAX_REQUESTS or not 0 < rps <= 4 or not 5 <= duration <= MAX_WORKLOAD_SECONDS:
        raise ValueError('Request budget exceeded.')
    rows, semaphore = [], asyncio.Semaphore(2)
    start = time.perf_counter()
    async with httpx.AsyncClient(timeout=8, trust_env=False, follow_redirects=False,
        limits=httpx.Limits(max_connections=2), transport=transport) as client:
        async def request(index):
            await asyncio.sleep(index / rps)
            async with semaphore:
                before, size, limited = time.perf_counter(), 0, False
                row = {'request': index, 'path': ['/api/health', '/beats', '/explore', '/'][index % 4]}
                try:
                    async with asyncio.timeout(8):
                        async with client.stream('GET', origin + row['path'], headers={'User-Agent': 'RORO-disposable-small-server/2026-10-13'}) as response:
                            async for chunk in response.aiter_bytes():
                                size += len(chunk)
                                if size > MAX_RESPONSE_BYTES: limited = True; break
                            row.update(status=response.status_code, bytes_observed=size, body_limited=limited)
                except (httpx.HTTPError, TimeoutError) as error:
                    row['failure_category'] = type(error).__name__
                row['duration_ms'] = round((time.perf_counter() - before) * 1000, 3)
                rows.append(row)
        await asyncio.gather(*(request(index) for index in range(requests)))
    durations = sorted(row['duration_ms'] for row in rows)
    return {'requests': sorted(rows, key=lambda row: row['request']),
        'elapsed_seconds': round(time.perf_counter() - start, 3),
        'latency_ms': {'p50': durations[int((len(durations)-1)*.5)], 'p95': durations[int((len(durations)-1)*.95)]},
        'note': 'Small sample; percentile values are descriptive and are not a capacity SLO.'}


class Fixture:
    def __init__(self, directory, images, worker_concurrency):
        self.run_id = uuid4().hex
        self.prefix = 'roro-small-' + self.run_id[:12]
        self.directory, self.images, self.worker_concurrency = Path(directory), images, worker_concurrency
        self.resources = []
        self.containers = {}
        self.env_path = self.directory / 'fixture.env'
        self.network = self.prefix + '-network'

    def tracked(self, kind, resource):
        self.resources.append((kind, resource))
        return resource

    def create(self, service, command=(), image=None, ports=False):
        budget, name = BUDGETS[service], self.prefix + '-' + service
        args = ['run', '-d', '--pull=never', '--name', name, '--label', LABEL + '=' + self.run_id,
            '--network', self.network, '--network-alias', service, '--cpus', str(budget['cpu']),
            '--memory', str(budget['memory_mib']) + 'm', '--memory-swap', str(budget['memory_mib']) + 'm',
            '--pids-limit', str(budget['pids']), '--log-opt', 'max-size=2m', '--log-opt', 'max-file=1',
            '--env-file', str(self.env_path)]
        if service == 'postgres': args += ['-v', self.prefix + '-pg:/var/lib/postgresql/data']
        if service in ('app', 'worker'): args += ['-v', self.prefix + '-media:/app/.storage', '-v', self.prefix + '-mail:/app/.mail']
        if ports: args += ['-p', '127.0.0.1::3000']
        args += [image or self.images.get(service, self.images['app']), *command]
        identifier = docker(*args)
        self.tracked('container', identifier)
        self.containers[service] = identifier
        return identifier

    def initialize(self):
        for image in set(self.images.values()):
            info = json.loads(docker('image', 'inspect', image))[0]
            if info.get('Os') != 'linux': raise ValueError('The fixture needs cached Linux images.')
        descriptor = os.open(self.env_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        password = secrets.token_urlsafe(32)
        values = {'NODE_ENV': 'production', 'APP_ENV': 'demo', 'APP_URL': 'http://127.0.0.1:3000',
            'AUTH_SECRET': secrets.token_urlsafe(48), 'PAYMENT_WEBHOOK_SECRET': secrets.token_urlsafe(48),
            'PAYMENT_PROVIDER': 'simulated', 'EMAIL_DRIVER': 'file', 'STORAGE_DRIVER': 'local',
            'LOCAL_STORAGE_DIR': '/app/.storage', 'DATABASE_URL': f'postgresql://roro:{password}@postgres:5432/roro?schema=public',
            'DATABASE_POOL_MAX': '4', 'DATABASE_CONNECTION_TIMEOUT_MS': '5000', 'DATABASE_IDLE_TIMEOUT_MS': '10000',
            'REDIS_URL': 'redis://redis:6379', 'POSTGRES_USER': 'roro', 'POSTGRES_PASSWORD': password, 'POSTGRES_DB': 'roro',
            'RORO_RECONCILIATION_ENABLED': '0', 'RORO_DJ_BRIDGE_SECRET': '', 'LLM_API_KEY': '',
            'YOUTUBE_API_KEY': '', 'SMTP_URL': '', 'MAX_AUDIO_UPLOAD_BYTES': '104857600',
            'SEED_RANDOM_SEED': 'small-server-synthetic-only'}
        with os.fdopen(descriptor, 'w') as handle:
            handle.write(''.join(f'{key}={value}\n' for key, value in values.items()))
        docker('network', 'create', '--internal', '--label', LABEL + '=' + self.run_id, self.network)
        self.tracked('network', self.network)
        for suffix in ('pg', 'media', 'mail'):
            volume = self.prefix + '-' + suffix
            docker('volume', 'create', '--label', LABEL + '=' + self.run_id, volume)
            self.tracked('volume', volume)
        self.create('postgres', ['postgres', '-c', 'max_connections=32', '-c', 'shared_buffers=96MB',
            '-c', 'work_mem=2MB', '-c', 'maintenance_work_mem=32MB', '-c', 'max_wal_size=128MB'])
        self.create('redis', ['redis-server', '--maxmemory', '64mb', '--maxmemory-policy', 'noeviction', '--save', '', '--appendonly', 'no'])
        before = time.monotonic()
        while time.monotonic() - before < 45:
            try:
                docker('exec', self.containers['postgres'], 'pg_isready', '-h', '127.0.0.1', '-U', 'roro', '-d', 'roro', timeout=5)
                break
            except RuntimeError: time.sleep(.5)
        else: raise RuntimeError('Fresh disposable database did not become ready.')
        self.create('app', ['node', 'node_modules/prisma/build/index.js', 'migrate', 'deploy'])
        docker('wait', self.containers['app'], timeout=120)
        state = json.loads(docker('container', 'inspect', self.containers['app']))[0]['State']
        if state.get('ExitCode') != 0: raise RuntimeError('Disposable schema migrations failed.')
        # Keep the migration container tracked until cleanup, but use another
        # distinct name for the serving process.
        migration_id = self.containers.pop('app')
        docker('container', 'rename', migration_id, self.prefix + '-migration')
        self.create('app', ['node', 'node_modules/next/dist/bin/next', 'start', '--hostname', '0.0.0.0', '--port', '3000'])
        docker('cp', str(Path(__file__).with_name('small_server_fixture.mjs')), self.containers['app'] + ':/tmp/small_server_fixture.mjs')

    def script(self, mode, payload=None, timeout=120):
        result = docker('exec', self.containers['app'], 'node', '--import', 'tsx', '--conditions=react-server',
            '/tmp/small_server_fixture.mjs', mode, *([json.dumps(payload)] if payload is not None else []), timeout=timeout)
        return json.loads(result.splitlines()[-1])

    def start_worker(self):
        # Use an independent smaller pool from the worker's first instruction.
        env = self.env_path.read_text().replace('DATABASE_POOL_MAX=4\n', 'DATABASE_POOL_MAX=2\n')
        worker_env = self.directory / 'worker.env'
        worker_env.write_text(env); worker_env.chmod(0o600)
        previous = self.env_path; self.env_path = worker_env
        try:
            self.create('worker', ['node', '--import', 'tsx', '--conditions=react-server', 'src/lib/queue/worker.ts',
                '--strict', '--concurrency=' + str(self.worker_concurrency)])
        finally: self.env_path = previous

    def verify_limits(self):
        network = json.loads(docker('network', 'inspect', self.network))[0]
        if network.get('Internal') is not True: raise ValueError('Runtime network permits external access.')
        report = {}
        for service, identifier in self.containers.items():
            info = json.loads(docker('container', 'inspect', identifier))[0]
            settings = info['HostConfig']; budget = BUDGETS[service]
            if (settings['NanoCpus'] != round(budget['cpu'] * 1e9)
                or settings['Memory'] != budget['memory_mib'] * 1024 ** 2
                or settings['MemorySwap'] != settings['Memory']
                or settings['PidsLimit'] != budget['pids']):
                raise ValueError('Docker did not apply the declared resource limits.')
            if set(info['NetworkSettings']['Networks']) != {self.network}:
                raise ValueError('Fixture is attached to an unexpected network.')
            if any(mount['Type'] == 'bind' for mount in info.get('Mounts', [])):
                raise ValueError('Existing host data must never be mounted in the fixture.')
            if info['HostConfig'].get('PortBindings'):
                raise ValueError('The no-egress resource fixture must not publish any host port.')
            report[service] = {'cpu_quota': budget['cpu'], 'memory_bytes': settings['Memory'],
                'swap_total_bytes': settings['MemorySwap'], 'pids_limit': settings['PidsLimit'], 'network_internal': True}
        return report

    def snapshot(self):
        lines = docker('stats', '--no-stream', '--format', '{{json .}}', *self.containers.values()).splitlines()
        by_id = {value[:12]: key for key, value in self.containers.items()}
        rows = []
        for line in lines:
            item = json.loads(line); service = by_id.get(item['ID'])
            used = item['MemUsage'].split('/')[0].strip()
            rows.append({'service': service, 'cpu_percent': float(item['CPUPerc'].rstrip('%')) if item['CPUPerc'] != '--' else None,
                'memory_bytes': parsed_bytes(used), 'pids': int(item['PIDs']) if item['PIDs'].isdigit() else None,
                'block_io': item['BlockIO'], 'network_io': item['NetIO']})
        query = "SELECT json_build_object('connections',(SELECT count(*) FROM pg_stat_activity WHERE datname='roro'),'database_bytes',pg_database_size('roro'),'job_states',(SELECT json_object_agg(status,n) FROM (SELECT status,count(*) n FROM \"JobRecord\" GROUP BY status) q));"
        db = json.loads(docker('exec', self.containers['postgres'], 'psql', '-U', 'roro', '-d', 'roro', '-Atc', query))
        raw_memory = docker('exec', self.containers['redis'], 'redis-cli', 'INFO', 'memory')
        redis = {key: int(value) for key, value in (line.split(':', 1) for line in raw_memory.splitlines() if ':' in line)
            if key in ('used_memory', 'used_memory_rss', 'maxmemory')}
        return {'recorded_at_utc': datetime.now(timezone.utc).isoformat(), 'containers': rows, 'database': db, 'redis': redis}

    async def phase(self, requests, rps, duration):
        snapshots, start = [], time.perf_counter()
        load = asyncio.create_task(asyncio.to_thread(self.script, 'http', {'requests': requests, 'rps': rps, 'duration': duration}))
        while time.perf_counter() - start < duration:
            snapshots.append(await asyncio.to_thread(self.snapshot))
            await asyncio.sleep(min(2, max(0, duration - (time.perf_counter() - start))))
        return {'http': await load, 'resource_samples': snapshots}

    def cleanup(self):
        outcomes = []
        # Containers must precede networks and their volumes, regardless of
        # creation order. Never use docker prune or a project-wide wildcard.
        ordered = [item for item in reversed(self.resources) if item[0] == 'container']
        ordered += [item for item in reversed(self.resources) if item[0] != 'container']
        for kind, resource in ordered:
            try: safe_cleanup(kind, resource, self.run_id); outcomes.append({'kind': kind, 'removed': True})
            except Exception as error: outcomes.append({'kind': kind, 'resource': resource, 'removed': False, 'failure_category': type(error).__name__})
        return outcomes


async def execute(args):
    validate_execution(args.app_image, args.postgres_image, args.redis_image, args.duration, args.requests, args.rps, args.worker_concurrency)
    report = plan(); report['scope'] = 'disposable_local_docker_budget_test'
    report['daemon'] = verify_local_daemon(); report['worker_concurrency'] = args.worker_concurrency
    report['images'] = {'app': args.app_image, 'postgres': args.postgres_image, 'redis': args.redis_image}
    with tempfile.TemporaryDirectory(prefix='roro-small-server-') as directory:
        filesystem = os.statvfs(directory)
        report['local_generator_filesystem_free_bytes_before'] = filesystem.f_bavail * filesystem.f_frsize
        fixture = Fixture(directory, report['images'], args.worker_concurrency)
        report['fixture_run_id'] = fixture.run_id
        try:
            report['last_stage'] = 'initialize'
            await asyncio.to_thread(fixture.initialize)
            report['last_stage'] = 'readiness'
            for _ in range(60):
                if (await asyncio.to_thread(fixture.script, 'ready'))['ready']: break
                await asyncio.sleep(1)
            else: raise RuntimeError('Disposable website did not pass database-backed readiness.')
            report['last_stage'] = 'synthetic_prepare'
            report['fixture'] = await asyncio.to_thread(fixture.script, 'prepare')
            report['last_stage'] = 'packaging'
            report['packaging'] = await asyncio.to_thread(fixture.script, 'packaging')
            report['last_stage'] = 'pool_exhaustion'
            report['pool_exhaustion'] = await asyncio.to_thread(fixture.script, 'pool')
            report['verified_limits'] = await asyncio.to_thread(fixture.verify_limits)
            report['last_stage'] = 'baseline'
            report['baseline'] = await fixture.phase(args.requests, args.rps, args.duration)
            report['last_stage'] = 'queue_and_worker'
            report['queued_jobs'] = await asyncio.to_thread(fixture.script, 'queue')
            await asyncio.to_thread(fixture.start_worker)
            report['verified_limits'] = await asyncio.to_thread(fixture.verify_limits)
            report['last_stage'] = 'audio_contention'
            report['audio_contention'] = await fixture.phase(args.requests, args.rps, args.duration)
            report['last_stage'] = 'stored_output_and_drain'
            report['stored_result'] = await asyncio.to_thread(fixture.script, 'inspect')
            drain_start = time.monotonic()
            while not report['stored_result']['completed_outputs_verified'] and time.monotonic() - drain_start < 60:
                await asyncio.sleep(3)
                remaining = 60 - (time.monotonic() - drain_start)
                if remaining <= 0: break
                try:
                    report['stored_result'] = await asyncio.to_thread(fixture.script, 'inspect', timeout=min(15, remaining))
                except subprocess.TimeoutExpired:
                    report['drain_stopped_category'] = 'inspection_deadline'
                    break
            report['bounded_drain_seconds'] = round(time.monotonic() - drain_start, 3)
            if report['stored_result']['completed_outputs_verified']:
                report['last_stage'] = 'recovery'
                report['recovery'] = await fixture.phase(args.requests, args.rps, args.duration)
            else:
                report['recovery'] = {'skipped': True, 'reason': 'Queued work did not drain; a recovery claim would be invalid.'}
            report['docker_media_filesystem_df_kib'] = docker('exec', fixture.containers['app'], 'df', '-Pk', '/app/.storage').splitlines()[-1].split()[1:5]
        except Exception as error:
            report['failure_category'] = type(error).__name__
            report['failure_stage'] = report['last_stage']
            report['failure_summary'] = str(error) if isinstance(error, (ValueError, RuntimeError)) else 'Fixture failed; no private response or command output retained.'
        finally:
            report['container_outcomes'] = {}
            for service, identifier in fixture.containers.items():
                try:
                    state = json.loads(docker('container', 'inspect', identifier))[0]['State']
                    report['container_outcomes'][service] = {key: state.get(key) for key in ('Running', 'OOMKilled', 'ExitCode')}
                except Exception as error:
                    report['container_outcomes'][service] = {'inspection_failure_category': type(error).__name__}
            report['cleanup'] = await asyncio.to_thread(fixture.cleanup)
    report['functional_pass'] = (not report.get('failure_category')
        and report.get('packaging', {}).get('published_blog_posts', 0) > 0
        and report.get('packaging', {}).get('runtime_blog_rendered') is True
        and report.get('packaging', {}).get('file_mail_writable_as_runtime_user') is True
        and report.get('pool_exhaustion', {}).get('observed_connections') == 2
        and report.get('pool_exhaustion', {}).get('exhausted_pool_request_refused') is True
        and report.get('pool_exhaustion', {}).get('recovered_after_release') is True
        and report.get('stored_result', {}).get('completed_outputs_verified') is True
        and all(item['removed'] for item in report.get('cleanup', []))
        and set(report.get('container_outcomes', {})) == set(BUDGETS)
        and all(state.get('Running') is True and not state.get('OOMKilled') for state in report.get('container_outcomes', {}).values())
        and all(not row.get('failure_category') and row.get('status') == 200 and not row.get('body_limited')
            for phase in ('baseline', 'audio_contention', 'recovery')
            for row in report.get(phase, {}).get('http', {}).get('requests', [])))
    report['recorded_at_utc'] = datetime.now(timezone.utc).isoformat()
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--execute-local', action='store_true')
    parser.add_argument('--app-image'); parser.add_argument('--postgres-image'); parser.add_argument('--redis-image')
    parser.add_argument('--duration', type=int, default=12)
    parser.add_argument('--requests', type=int, default=10)
    parser.add_argument('--rps', type=float, default=2)
    parser.add_argument('--worker-concurrency', type=int, choices=(1, 2), default=1)
    parser.add_argument('--output')
    args = parser.parse_args()
    report = asyncio.run(execute(args)) if args.execute_local else plan()
    encoded = json.dumps(report, indent=2)
    if args.output:
        descriptor = os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(descriptor, 'w') as handle: handle.write(encoded + '\n')
    else: print(encoded)
    if args.execute_local and not report.get('functional_pass'): raise SystemExit(1)


if __name__ == '__main__': main()
