#!/usr/bin/env python3
"""Fixed-budget local audio acceptance, not a production capacity certificate.

Default prints a no-network plan. Execution uses exact cached image IDs and an
internal Docker network, empty databases and synthetic files. No product lease,
retry, decoder deadline or generation setting is changed. Historical fixture
receipts and the earlier 60-second reproducer remain intact.
"""
import argparse
import asyncio
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time

from small_server_fixture import BUDGETS, Fixture, LABEL, docker, plan as old_plan, validate_execution, verify_local_daemon

GENERATOR_BUDGET = {'cpu': .2, 'memory_mib': 96, 'pids': 32}
MAX_OBSERVATION_SECONDS = 900
MAX_READY_REQUESTS = 20


def plan():
    result = old_plan()
    result['scope'] = 'plan_only_no_network_audio_acceptance'
    result['limits'].update(synthetic_audio_jobs=6, synthetic_tracks=5,
        browse_http_requests=38, readiness_http_requests_max=MAX_READY_REQUESTS,
        total_http_requests_max=38 + MAX_READY_REQUESTS, observation_seconds=MAX_OBSERVATION_SECONDS)
    result['generator_outside_service_budget'] = GENERATOR_BUDGET
    result['limitations'] = [value for value in result['limitations'] if 'generation uses app-container' not in value]
    result['limitations'].append('External internal-network generator is outside service quotas but shares Docker host resources.')
    result['stages'] = ['host_pressure_preflight', 'migration_and_website_startup', 'cold_routes',
        'warm_routes', 'worker_readiness', 'warm_browse', 'queued_audio_contention_and_drain',
        'SIGKILL_restart_natural_lease_expiry', 'stored_file_outage_retry', 'superseded_job_fencing',
        'stored_hash_waveform_owner_readback', 'exact_label_cleanup']
    return result


def command_numbers(command):
    return subprocess.run(command, capture_output=True, text=True, check=True, timeout=10).stdout


def vm_counters():
    if sys.platform == 'darwin':
        output = command_numbers(['vm_stat'])
        page = int(re.search(r'page size of (\d+) bytes', output).group(1))
        values = {name: int(re.search(r'^' + name + r':\s*(\d+)', output, re.M).group(1))
            for name in ('Swapins', 'Swapouts')}
        return {'page_bytes': page, **values}
    text = Path('/proc/vmstat').read_text()
    return {'page_bytes': os.sysconf('SC_PAGE_SIZE'),
        **{name: int(re.search(r'^' + key + r'\s+(\d+)', text, re.M).group(1))
            for name, key in [('Swapins', 'pswpin'), ('Swapouts', 'pswpout')]}}


def host_preflight():
    """Do not repeat a resource experiment under severe shared-host pressure."""
    before, start = vm_counters(), time.monotonic()
    time.sleep(10)
    after, elapsed = vm_counters(), time.monotonic() - start
    cpus, load = os.cpu_count() or 1, os.getloadavg()
    if sys.platform == 'darwin':
        output = command_numbers(['memory_pressure'])
        free_percent = int(re.search(r'System-wide memory free percentage:\s*(\d+)%', output).group(1))
    else:
        values = {name: int(value) for name, value in re.findall(r'^(MemTotal|MemAvailable):\s+(\d+)', Path('/proc/meminfo').read_text(), re.M)}
        free_percent = round(values['MemAvailable'] / values['MemTotal'] * 100, 1)
    paging = {name: round(max(0, after[name] - before[name]) * after['page_bytes'] / elapsed, 1)
        for name in ('Swapins', 'Swapouts')}
    reasons = []
    if load[0] / cpus > .75: reasons.append('shared_host_load_exceeds_75_percent_of_logical_cpus')
    if free_percent < 15: reasons.append('memory_pressure_available_below_15_percent')
    if paging['Swapins'] + paging['Swapouts'] > 5 * 1024**2: reasons.append('active_swap_io_exceeds_5_mib_per_second')
    return {'recorded_at_utc': datetime.now(timezone.utc).isoformat(), 'logical_cpus': cpus,
        'load_average': list(load), 'memory_free_percent': free_percent,
        'sample_seconds': round(elapsed, 3), 'swap_io_bytes_per_second': paging,
        'safe_for_one_bounded_approximation': not reasons, 'refusal_reasons': reasons,
        'interpretation': 'Historical swap allocation is not active paging. Shared Mac/Docker measurements remain approximate.'}


class AudioFixture(Fixture):
    def cleanup(self):
        # A Docker create acknowledgement can be lost after the resource was
        # created. Reconcile only this run's exact label before removal, then
        # retain the base implementation's per-resource ownership recheck.
        discovery_failures = []
        for kind, arguments in (
            ('container', ('container', 'ls', '-a', '--no-trunc', '--format', '{{.ID}}')),
            ('network', ('network', 'ls', '--format', '{{.Name}}')),
            ('volume', ('volume', 'ls', '--format', '{{.Name}}')),
        ):
            try:
                raw = docker(*arguments, '--filter', 'label=' + LABEL + '=' + self.run_id)
                for resource in raw.splitlines():
                    if resource and (kind, resource) not in self.resources: self.resources.append((kind, resource))
            except Exception as error:
                discovery_failures.append({'kind': kind, 'removed': False,
                    'failure_category': 'owned_resource_discovery_' + type(error).__name__})
        return super().cleanup() + discovery_failures

    def create_generator(self):
        name = self.prefix + '-generator'
        identifier = docker('run', '-d', '--pull=never', '--name', name, '--label', LABEL + '=' + self.run_id,
            '--network', self.network, '--network-alias', 'generator', '--cpus', '.2', '--memory', '96m',
            '--memory-swap', '96m', '--pids-limit', '32', '--log-opt', 'max-size=1m', '--log-opt', 'max-file=1',
            '--env', 'NODE_ENV=production', self.images['app'], 'node', '-e', 'setInterval(()=>{},60000)')
        self.tracked('container', identifier)
        self.generator = identifier
        docker('cp', str(Path(__file__).with_name('small_server_generator.mjs')), identifier + ':/tmp/generator.mjs')
        info = json.loads(docker('container', 'inspect', identifier))[0]
        if info['HostConfig'].get('PortBindings') or info['Mounts'] or set(info['NetworkSettings']['Networks']) != {self.network}:
            raise ValueError('External generator must have only its internal network and no data mounts/host ports.')
        self.generator_limits = {'outside_service_envelope': True, 'cpu': info['HostConfig']['NanoCpus'] / 1e9,
            'memory_bytes': info['HostConfig']['Memory'], 'pids_limit': info['HostConfig']['PidsLimit'],
            'has_application_secrets': any(key.split('=', 1)[0] in ('AUTH_SECRET', 'DATABASE_URL', 'PAYMENT_WEBHOOK_SECRET')
                for key in info['Config'].get('Env', []))}
        if self.generator_limits['has_application_secrets']: raise ValueError('Generator unexpectedly received application secrets.')
        if (self.generator_limits['cpu'] != GENERATOR_BUDGET['cpu']
            or self.generator_limits['memory_bytes'] != GENERATOR_BUDGET['memory_mib'] * 1024**2
            or self.generator_limits['pids_limit'] != GENERATOR_BUDGET['pids']
            or info['HostConfig']['MemorySwap'] != info['HostConfig']['Memory']):
            raise ValueError('External generator resource limits were not enforced.')

    def generator_script(self, payload):
        raw = docker('exec', self.generator, 'node', '/tmp/generator.mjs', json.dumps(payload), timeout=60)
        return json.loads(raw.splitlines()[-1])

    def start_worker(self):
        env = self.env_path.read_text().replace('DATABASE_POOL_MAX=4\n', 'DATABASE_POOL_MAX=2\n')
        env += 'PGAPPNAME=roro-audio-worker-fixture\nRORO_UPLOAD_CLEANUP_ENABLED=0\n'
        worker_env = self.directory / 'worker.env'
        worker_env.write_text(env); worker_env.chmod(0o600)
        previous = self.env_path; self.env_path = worker_env
        try:
            self.create('worker', ['node', '--import', 'tsx', '--conditions=react-server', 'src/lib/queue/worker.ts',
                '--strict', '--queues=media', '--concurrency=1'])
        finally: self.env_path = previous

    def sql(self, query):
        value = docker('exec', self.containers['postgres'], 'psql', '-U', 'roro', '-d', 'roro', '-Atc', query, timeout=10)
        return json.loads(value)

    def job_snapshot(self):
        return self.sql('''SELECT coalesce(json_agg(row_to_json(q)), '[]'::json) FROM
          (SELECT id,name,status,attempts,"createdAt","startedAt","finishedAt","runAt","leaseExpiresAt",
            CASE WHEN "lastError" LIKE '%lease%' OR "lastError" LIKE '%Worker stopped%' THEN 'worker_lease'
              WHEN "lastError" LIKE '%stored master%' THEN 'storage_unavailable'
              WHEN "lastError" LIKE '%newer audio upload won%' THEN 'stale_version_fence'
              WHEN "lastError" IS NOT NULL THEN 'other_safe_job_failure' ELSE NULL END failure_category
           FROM "JobRecord" ORDER BY "createdAt") q;''')

    def worker_poll_ready(self):
        info = json.loads(docker('container', 'inspect', self.containers['worker']))[0]['State']
        if not info.get('Running'): raise RuntimeError('Disposable worker exited during startup.')
        logs = docker('logs', '--tail', '100', self.containers['worker'])
        registry = '[worker] starting' in logs and 'placeholders: []' in logs
        polled = self.sql("SELECT json_build_object('polled',exists(SELECT 1 FROM pg_stat_activity WHERE application_name='roro-audio-worker-fixture' AND state='idle' AND query LIKE '%JobRecord%'));")['polled']
        return registry and polled

    def process_observed(self):
        raw = docker('exec', self.containers['worker'], 'sh', '-c',
            'for f in /proc/[0-9]*/comm; do cat "$f" 2>/dev/null; done', timeout=5)
        return 'ffmpeg' in raw.splitlines()

    def scratch_snapshot(self):
        raw = docker('exec', self.containers['worker'], 'sh', '-c',
            "find /tmp -maxdepth 1 -type d -name 'roro-audio-*' -exec du -sk '{}' +", timeout=10)
        rows = [line.split(maxsplit=1) for line in raw.splitlines() if line]
        return {'directories': len(rows), 'allocated_bytes': sum(int(row[0]) * 1024 for row in rows),
            'scope': 'Fresh disposable worker scratch; no existing host folders were mounted or inspected.',
            'cleanup': 'Removed only when the exact labelled fixture container is destroyed; no blind application janitor claim.'}

    def sampled_snapshot(self):
        report = self.snapshot()
        report['cpu_throttling'] = {}
        for service in ('app', 'worker'):
            if service not in self.containers: continue
            raw = docker('exec', self.containers[service], 'cat', '/sys/fs/cgroup/cpu.stat')
            report['cpu_throttling'][service] = {key: int(value) for key, value in (line.split() for line in raw.splitlines())
                if key in ('usage_usec', 'nr_periods', 'nr_throttled', 'throttled_usec')}
        return report

    async def phase(self, requests, rps, duration):
        snapshots, start = [], time.perf_counter()
        config = {'requests': requests, 'rps': rps, 'duration': duration}
        task = asyncio.create_task(asyncio.to_thread(self.generator_script, config))
        while not task.done() and time.perf_counter() - start < duration:
            snapshots.append(await asyncio.to_thread(self.sampled_snapshot))
            await asyncio.sleep(2)
        return {'http': await task, 'resource_samples': snapshots}


async def wait_worker(fixture, remaining):
    start = time.monotonic()
    while time.monotonic() - start < min(120, remaining):
        if await asyncio.to_thread(fixture.worker_poll_ready):
            return {'ready': True, 'seconds': round(time.monotonic() - start, 3),
                'evidence': 'strict registry loaded and completed an idle durable JobRecord poll before enqueue'}
        await asyncio.sleep(2)
    raise RuntimeError('Worker did not complete a real queue poll before the startup observation cap.')


async def wait_jobs(fixture, ids, deadline, predicate=None):
    start, observations, last_sample = time.monotonic(), [], 0
    predicate = predicate or (lambda rows: len(rows) == len(ids) and all(row['status'] == 'SUCCEEDED' for row in rows))
    while time.monotonic() < deadline:
        all_rows = await asyncio.to_thread(fixture.job_snapshot)
        rows = [row for row in all_rows if row['id'] in ids]
        observations.append({'elapsed_seconds': round(time.monotonic() - start, 3), 'jobs': rows})
        if predicate(rows):
            return {'completed': True, 'seconds': round(time.monotonic() - start, 3), 'jobs': rows, 'observations': observations}
        if any(row['status'] == 'DEAD' for row in rows):
            return {'completed': False, 'seconds': round(time.monotonic() - start, 3), 'jobs': rows, 'observations': observations,
                'failure_category': 'terminal_dead_letter'}
        if time.monotonic() - last_sample >= 15:
            last_sample = time.monotonic()
            observations[-1]['resource_sample'] = await asyncio.to_thread(fixture.sampled_snapshot)
        await asyncio.sleep(3)
    return {'completed': False, 'seconds': round(time.monotonic() - start, 3),
        'jobs': rows if observations else [], 'observations': observations, 'failure_category': 'fixed_observation_cap'}


def job_timings(rows):
    timings = []
    for row in rows:
        created = datetime.fromisoformat(row['createdAt'])
        started = datetime.fromisoformat(row['startedAt']) if row.get('startedAt') else None
        finished = datetime.fromisoformat(row['finishedAt']) if row.get('finishedAt') else None
        timings.append({'id': row['id'], 'attempts': row['attempts'], 'status': row['status'],
            'final_attempt_queue_wait_ms': round((started - created).total_seconds() * 1000, 3) if started else None,
            'final_attempt_processing_ms': round((finished - started).total_seconds() * 1000, 3) if finished and started else None,
            'total_queue_to_finish_ms': round((finished - created).total_seconds() * 1000, 3) if finished else None})
    return timings


async def execute(args):
    validate_execution(args.app_image, args.postgres_image, args.redis_image, 12, 10, 2, 1)
    report = plan(); report['scope'] = 'disposable_final_image_audio_acceptance'
    report['host_before'] = await asyncio.to_thread(host_preflight)
    if not report['host_before']['safe_for_one_bounded_approximation']:
        report.update(functional_pass=False, blocked='shared_host_pressure_preflight', cleanup=[],
            recorded_at_utc=datetime.now(timezone.utc).isoformat())
        return report
    report['daemon'] = verify_local_daemon()
    if str(report['daemon'].get('CgroupVersion')) != '2':
        raise ValueError('Audio acceptance requires cgroup v2 for its measured CPU throttling counters.')
    report['images'] = {'app': args.app_image, 'postgres': args.postgres_image, 'redis': args.redis_image}
    before = time.monotonic()
    with tempfile.TemporaryDirectory(prefix='roro-audio-acceptance-') as directory:
        filesystem = os.statvfs(directory)
        report['host_fixture_filesystem_free_bytes_before'] = filesystem.f_bavail * filesystem.f_frsize
        fixture = AudioFixture(directory, report['images'], 1)
        report['fixture_run_id'] = fixture.run_id
        try:
            report['last_stage'] = 'initialize_final_cached_image'
            await asyncio.to_thread(fixture.initialize)
            report['migration_and_web_start_seconds'] = round(time.monotonic() - before, 3)
            await asyncio.to_thread(fixture.create_generator)
            report['verified_generator'] = fixture.generator_limits
            ready_started = time.monotonic()
            report['website_readiness_requests'] = 0
            while time.monotonic() - ready_started < 120 and report['website_readiness_requests'] < MAX_READY_REQUESTS:
                report['website_readiness_requests'] += 1
                if (await asyncio.to_thread(fixture.generator_script, {'mode': 'ready'}))['ready']: break
                await asyncio.sleep(1)
            else: raise RuntimeError('Disposable website did not reach database-backed readiness.')
            report['website_ready_seconds_including_migration'] = round(time.monotonic() - before, 3)
            report['fixture'] = await asyncio.to_thread(fixture.script, 'prepare')
            report['packaging'] = await asyncio.to_thread(fixture.script, 'packaging')
            report['last_stage'] = 'cold_routes'
            report['cold_routes'] = await fixture.phase(4, 1, 8)
            report['warmup_routes'] = await fixture.phase(4, 1, 8)
            report['last_stage'] = 'worker_ready_before_audio_enqueue'
            await asyncio.to_thread(fixture.start_worker)
            report['worker_startup'] = await wait_worker(fixture, 120)
            report['verified_service_limits'] = await asyncio.to_thread(fixture.verify_limits)
            report['warm_baseline'] = await fixture.phase(10, 2, 12)
            deadline = time.monotonic() + MAX_OBSERVATION_SECONDS
            report['last_stage'] = 'two_initial_real_audio_jobs'
            report['queued_jobs'] = await asyncio.to_thread(fixture.script, 'queue')
            report['audio_contention'] = await fixture.phase(10, 2, 12)
            report['initial_drain'] = await wait_jobs(fixture, report['queued_jobs']['job_ids'], deadline)
            report['initial_job_timings'] = job_timings(report['initial_drain']['jobs'])
            report['stored_initial_outputs'] = await asyncio.to_thread(fixture.script, 'inspect', timeout=90)
            if not report['initial_drain']['completed'] or not report['stored_initial_outputs']['completed_outputs_verified']:
                raise RuntimeError('Initial queued outputs failed exact bytes/waveform/ownership acceptance.')
            report['last_stage'] = 'prepare_synthetic_recovery'
            report['recovery_fixture'] = await asyncio.to_thread(fixture.script, 'recovery-prepare')
            report['last_stage'] = 'interrupted_processing'
            interrupted = await asyncio.to_thread(fixture.script, 'recovery-queue', {'scenario': 'interruption'})
            report['interrupted_queued'] = interrupted
            running = await wait_jobs(fixture, interrupted['job_ids'], min(deadline, time.monotonic() + 45),
                lambda rows: any(row['status'] == 'RUNNING' for row in rows))
            if not running['completed']: raise RuntimeError('Interruption target never entered processing.')
            process_start = time.monotonic()
            observed = False
            while time.monotonic() - process_start < 20 and time.monotonic() < deadline:
                observed = await asyncio.to_thread(fixture.process_observed)
                if observed: break
                await asyncio.sleep(.5)
            if not observed: raise RuntimeError('An actual ffmpeg child was not observed; refusing to claim mid-processing interruption.')
            report['processing_interruption'] = {'running_job_observed': True, 'ffmpeg_child_observed': True,
                'method': 'SIGKILL only the exact labelled disposable worker; natural five-minute lease remains unchanged'}
            await asyncio.to_thread(docker, 'kill', '--signal', 'KILL', fixture.containers['worker'])
            report['after_kill_jobs'] = await asyncio.to_thread(fixture.job_snapshot)
            await asyncio.to_thread(docker, 'start', fixture.containers['worker'])
            report['worker_restart'] = await wait_worker(fixture, deadline - time.monotonic())
            report['interruption_recovery'] = await wait_jobs(fixture, interrupted['job_ids'], deadline)
            if not report['interruption_recovery']['completed'] or not all(row['attempts'] >= 2 for row in report['interruption_recovery']['jobs']):
                raise RuntimeError('Interrupted work did not recover through its real lease/backoff retry.')
            report['last_stage'] = 'stored_file_outage'
            await asyncio.to_thread(docker, 'pause', fixture.containers['worker'])
            missing = await asyncio.to_thread(fixture.script, 'recovery-queue', {'scenario': 'missing-file'})
            report['missing_file_queued'] = missing
            await asyncio.to_thread(fixture.script, 'missing-file', {'hide': True})
            await asyncio.to_thread(docker, 'unpause', fixture.containers['worker'])
            report['storage_failure'] = await wait_jobs(fixture, missing['job_ids'], min(deadline, time.monotonic() + 60),
                lambda rows: any(row['status'] == 'FAILED' for row in rows))
            if not report['storage_failure']['completed']: raise RuntimeError('Missing-file failure was not observed.')
            await asyncio.to_thread(fixture.script, 'missing-file', {'hide': False})
            report['storage_recovery'] = await wait_jobs(fixture, missing['job_ids'], deadline)
            if not report['storage_recovery']['completed'] or not all(row['attempts'] >= 2 for row in report['storage_recovery']['jobs']):
                raise RuntimeError('Stored-file restoration did not recover via the normal durable retry.')
            report['last_stage'] = 'stale_version_fence'
            old = await asyncio.to_thread(fixture.script, 'recovery-queue', {'scenario': 'stale-version', 'phase': 'old'})
            report['stale_old_queued'] = old
            running = await wait_jobs(fixture, old['job_ids'], min(deadline, time.monotonic() + 45),
                lambda rows: any(row['status'] == 'RUNNING' for row in rows))
            if not running['completed']: raise RuntimeError('Old-version target never entered real processing.')
            process_start = time.monotonic()
            observed = False
            while time.monotonic() - process_start < 20 and time.monotonic() < deadline:
                observed = await asyncio.to_thread(fixture.process_observed)
                if observed: break
                await asyncio.sleep(.5)
            if not observed: raise RuntimeError('Old-version ffmpeg was not observed; refusing to claim an in-flight stale-writer test.')
            await asyncio.to_thread(docker, 'pause', fixture.containers['worker'])
            current = await asyncio.to_thread(fixture.script, 'recovery-queue', {'scenario': 'stale-version', 'phase': 'current'})
            report['stale_current_queued'] = current
            report['stale_writer_was_in_flight'] = True
            await asyncio.to_thread(docker, 'unpause', fixture.containers['worker'])
            report['stale_version_recovery'] = await wait_jobs(fixture, old['job_ids'] + current['job_ids'], deadline)
            if not report['stale_version_recovery']['completed']: raise RuntimeError('Superseded/current reserved jobs did not drain.')
            if not any(row['id'] in old['job_ids'] and row['attempts'] >= 2 for row in report['stale_version_recovery']['jobs']):
                raise RuntimeError('The superseded attempt did not exercise its late-write fence and normal retry.')
            if not any(row['id'] in old['job_ids'] and row.get('failure_category') == 'stale_version_fence'
                for sample in report['stale_version_recovery']['observations'] for row in sample['jobs']):
                raise RuntimeError('A specific stale-version fence failure was not captured; a generic retry is insufficient evidence.')
            report['last_stage'] = 'recovery_bytes_and_warm_browse'
            report['stored_recovery_outputs'] = await asyncio.to_thread(fixture.script, 'recovery-inspect', timeout=90)
            report['all_job_timings'] = job_timings(report['stored_recovery_outputs']['jobs'])
            report['scratch_after_recovered_jobs'] = await asyncio.to_thread(fixture.scratch_snapshot)
            report['post_recovery_browse'] = await fixture.phase(10, 2, 12)
            report['docker_media_filesystem_df_kib'] = docker('exec', fixture.containers['app'], 'df', '-Pk', '/app/.storage').splitlines()[-1].split()[1:5]
            report['observation_seconds'] = round(MAX_OBSERVATION_SECONDS - max(0, deadline - time.monotonic()), 3)
            report['host_after'] = await asyncio.to_thread(host_preflight)
        except Exception as error:
            report['failure_category'] = type(error).__name__
            report['failure_stage'] = report['last_stage']
            report['failure_summary'] = str(error) if isinstance(error, (RuntimeError, ValueError)) else 'Isolated fixture failed; private command/log data is excluded.'
        finally:
            if 'postgres' in fixture.containers:
                try: report['final_job_states'] = await asyncio.to_thread(fixture.job_snapshot)
                except Exception as error: report['final_job_inspection_failure_category'] = type(error).__name__
            report['container_outcomes'] = {}
            for service, identifier in fixture.containers.items():
                try:
                    info = json.loads(docker('container', 'inspect', identifier))[0]['State']
                    report['container_outcomes'][service] = {key: info.get(key) for key in ('Running', 'OOMKilled', 'ExitCode')}
                except Exception as error: report['container_outcomes'][service] = {'inspection_failure_category': type(error).__name__}
            report['cleanup'] = await asyncio.to_thread(fixture.cleanup)
    phases = ('cold_routes', 'warmup_routes', 'warm_baseline', 'audio_contention', 'post_recovery_browse')
    expected_counts = dict(zip(phases, (4, 4, 10, 10, 10)))
    report['functional_pass'] = (not report.get('failure_category')
        and report.get('stored_initial_outputs', {}).get('completed_outputs_verified') is True
        and report.get('stored_recovery_outputs', {}).get('completed_outputs_verified') is True
        and len(report.get('stored_recovery_outputs', {}).get('jobs', [])) == 6
        and all(row['status'] == 'SUCCEEDED' for row in report.get('stored_recovery_outputs', {}).get('jobs', []))
        and all(len(report.get(phase, {}).get('http', {}).get('requests', [])) == expected_counts[phase] for phase in phases)
        and all(row.get('status') == 200 and not row.get('failure_category') and not row.get('body_limited')
            for phase in phases for row in report.get(phase, {}).get('http', {}).get('requests', []))
        and all(item['removed'] for item in report.get('cleanup', []))
        and set(report.get('container_outcomes', {})) == set(BUDGETS)
        and all(state.get('Running') is True and not state.get('OOMKilled')
            for state in report.get('container_outcomes', {}).values()))
    report['recorded_at_utc'] = datetime.now(timezone.utc).isoformat()
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--execute-local', action='store_true')
    parser.add_argument('--app-image'); parser.add_argument('--postgres-image'); parser.add_argument('--redis-image')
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
