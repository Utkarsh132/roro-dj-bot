#!/usr/bin/env python3
"""Plan by default; guarded local TLS/restore/code-rollback rehearsal only.

Original backups are restored in a separate no-egress database/storage directory.
The served schema has only two synthetic accounts. No provider/inference/worker
is called, no port is published, and no OS/browser trust is changed.
"""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import sqlite3
import subprocess
import tarfile
import tempfile
import time
from uuid import uuid4

LABEL = 'roro.readiness.staging'
IMAGE = re.compile(r'^sha256:[a-f0-9]{64}$')
MAX_RESTORE_BYTES = 512 * 1024 * 1024
MAX_RESTORE_FILES = 4096
ROOT = Path(__file__).resolve().parents[2]
TEMPLATES = ROOT / 'deployment/private-beta'
FEEDBACK_MIGRATION = ROOT / 'main website/prisma/migrations/20261014201500_private_feedback/migration.sql'


class FixtureProbeFailure(RuntimeError):
    def __init__(self, proof):
        super().__init__('synthetic_fixture_probe_failed')
        self.proof = proof


def plan():
    return {'scope': 'preparation_only_no_network', 'production_contact': False, 'model_changed': False,
        'required_inputs': ['final cached website image', 'compatible cached rollback image', 'cached Caddy/PG/Redis images',
            'protected backup directory'], 'actual_staging_domain': 'not_selected', 'inference_host': 'not_selected',
        'physical_devices': 'user_deferred_iPhone_Air_and_Mi_Pad6_tablet',
        'gates': ['private validated TLS/SNI/Host and real Secure website cookies', 'two synthetic owners and exact private Range bytes',
            'protected original PG/SQLite/storage restore comparison', 'exact additive Feedback migration in synthetic database only',
            'code/config rollback with Copilot held disabled and accepted synthetic media, feedback and financial row retained'],
        'limits': {'http_response_bytes': 524288, 'request_deadline_seconds': 15, 'active_ai_generations': 0,
            'public_ports': 0, 'original_rows_served': 0},
        'unverified': ['real staging/public domain', 'physical browsers', 'actual private Copilot API/inference HTTPS connection',
            'Copilot conversation rollback', 'payment/email provider workflows', 'throughput/capacity']}


def command(args, *, input_bytes=None, timeout=120):
    result = subprocess.run(args, input=input_bytes, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout)
    if result.returncode:
        for line in result.stderr.splitlines():
            try: proof = json.loads(line)
            except (ValueError, UnicodeError): continue
            if (isinstance(proof, dict) and proof.get('readiness_fixture_failure') is True
                    and isinstance(proof.get('category'), str) and re.fullmatch('[a-z_]{1,100}', proof['category'])
                    and isinstance(proof.get('completed_checks'), list) and len(proof['completed_checks']) <= 40
                    and all(isinstance(value,str) and re.fullmatch('[a-z_]{1,100}',value) for value in proof['completed_checks'])):
                raise FixtureProbeFailure({'category':proof['category'],'completed_checks':proof['completed_checks']})
        # stderr can include private restored rows or secrets; never print it.
        raise RuntimeError('isolated_command_failed')
    return result.stdout


def docker(*args, input_bytes=None, timeout=120):
    return command(['docker', *map(str, args)], input_bytes=input_bytes, timeout=timeout)


def validate_local(images):
    if any(not IMAGE.fullmatch(value or '') for value in images):
        raise ValueError('Require exact already cached immutable image IDs; tags/pulls denied.')
    endpoint = docker('context', 'inspect', '--format', '{{.Endpoints.docker.Host}}').decode().strip()
    if not endpoint.startswith('unix://') or (os.environ.get('DOCKER_HOST') and not os.environ['DOCKER_HOST'].startswith('unix://')):
        raise ValueError('Only a local Unix Docker daemon is permitted.')
    for value in images:
        if json.loads(docker('image', 'inspect', value))[0]['Id'] != value:
            raise ValueError('Cached image identity mismatch.')


def safe_member(name):
    path = Path(name)
    if path.is_absolute() or '..' in path.parts or '\\' in name:
        raise ValueError('Archive member escapes the protected restore directory.')
    return path


def restore_storage(archive, destination):
    files = 0; total = 0
    with tarfile.open(archive, 'r:gz') as source:
        for item in source:
            relative = safe_member(item.name)
            if not (item.isdir() or item.isfile()):
                raise ValueError('Links/special files are not restored.')
            target = destination / relative
            if item.isdir(): target.mkdir(parents=True, exist_ok=True, mode=0o700); continue
            total += item.size
            if total > MAX_RESTORE_BYTES or files >= MAX_RESTORE_FILES:
                raise ValueError('Restore exceeds the declared512MiB/4096-file bound.')
            target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            with source.extractfile(item) as incoming, target.open('xb') as outgoing:
                expected = hashlib.sha256(); observed = hashlib.sha256()
                while chunk := incoming.read(65536): expected.update(chunk); outgoing.write(chunk)
                outgoing.flush(); os.fsync(outgoing.fileno())
            target.chmod(0o600)
            with target.open('rb') as restored:
                while chunk := restored.read(65536): observed.update(chunk)
            if expected.digest() != observed.digest(): raise RuntimeError('restored_file_hash_mismatch')
            files += 1
    return {'files_verified': files, 'bytes_verified': total, 'changed_files': 0, 'links_restored': 0}


def verify_asset_files(rows, restored):
    roots = list(restored.rglob('.storage'))
    checked = matched = unresolved = 0
    for row in rows:
        if row.get('status') != 'READY': continue
        checked += 1
        relative = safe_member(row['storageBucket']) / safe_member(row['storageKey'])
        candidates = [folder/relative for folder in roots if (folder/relative).is_file()]
        if len(candidates) != 1:
            unresolved += 1; continue
        observed = hashlib.sha256(); size = 0
        with candidates[0].open('rb') as source:
            while chunk := source.read(65536): observed.update(chunk); size += len(chunk)
        if size != row['byteSize'] or observed.hexdigest() != row['sha256']:
            raise RuntimeError('restored_ready_asset_bytes_mismatch')
        matched += 1
    return {'ready_references_checked':checked,'stored_bytes_matching_rows':matched,'unresolved_ready_references':unresolved,
        'unresolved_note':'Missing/external references are reported without changing READY or deleting data; baseline reconciliation required.'}


def sqlite_fingerprint(connection):
    result = {}
    for (name,) in connection.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"):
        if not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]*', name): raise ValueError('Unexpected SQLite table identifier.')
        records = []
        for row in connection.execute(f'SELECT * FROM "{name}"'):
            records.append(json.dumps([{'bytes_sha256': hashlib.sha256(value).hexdigest()} if isinstance(value, bytes) else value for value in row], separators=(',', ':'), ensure_ascii=False))
        result[name] = (len(records), hashlib.sha256('\n'.join(sorted(records)).encode()).hexdigest())
    return result


def restore_sqlite(source, target):
    with sqlite3.connect(f'file:{source}?mode=ro', uri=True) as original, sqlite3.connect(target) as restored:
        before = sqlite_fingerprint(original); original.backup(restored)
        if sqlite_fingerprint(restored) != before or restored.execute('PRAGMA integrity_check').fetchone()[0] != 'ok':
            raise RuntimeError('sqlite_restore_mismatch')
        foreign = restored.execute('PRAGMA foreign_key_check').fetchall()
        if foreign: raise RuntimeError('sqlite_restore_foreign_key_failure')
    target.chmod(0o600)
    return {'original_rows_verified': sum(value[0] for value in before.values()), 'tables_verified': len(before),
        'integrity_ok': True, 'ownership_rows_unchanged': True}


def certificates(folder):
    folder.mkdir(mode=0o700)
    command(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-sha256',
        '-subj', '/CN=RORO disposable readiness CA', '-keyout', str(folder/'ca.key'), '-out', str(folder/'ca.pem')])
    command(['openssl', 'req', '-new', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=website.readiness.test',
        '-keyout', str(folder/'service.key'), '-out', str(folder/'service.csr')])
    (folder/'san.ext').write_text('subjectAltName=DNS:website.readiness.test,DNS:copilot.readiness.test\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n')
    command(['openssl', 'x509', '-req', '-in', str(folder/'service.csr'), '-CA', str(folder/'ca.pem'), '-CAkey', str(folder/'ca.key'),
        '-CAcreateserial', '-days', '2', '-sha256', '-extfile', str(folder/'san.ext'), '-out', str(folder/'service.pem')])
    for entry in folder.iterdir(): entry.chmod(0o600)


class Fixture:
    def __init__(self, directory):
        self.run_id = uuid4().hex
        self.prefix = 'roro-readiness-' + self.run_id[:12]
        self.resources = []; self.containers = {}; self.folder = directory
        self.network = self.prefix + '-net'

    def volume(self, name):
        value = self.prefix + '-' + name
        docker('volume', 'create', '--label', LABEL+'='+self.run_id, value)
        self.resources.append(('volume', value)); return value

    def start(self, role, image, extra, entrypoint=None, tail=None):
        args = ['run', '-d', '--pull=never', '--name', self.prefix+'-'+role,
            '--label', LABEL+'='+self.run_id, '--network', self.network,
            '--cpus', '.5' if role=='app' else '.2', '--memory', '640m' if role=='app' else '512m' if role=='postgres' else '96m',
            '--pids-limit', '128']
        if entrypoint: args += ['--entrypoint', entrypoint]
        args += extra + [image] + (tail or [])
        identifier = docker(*args).decode().strip()
        self.resources.append(('container', identifier)); self.containers[role] = identifier; return identifier

    def exec(self, role, *args, input_bytes=None, timeout=120):
        return docker('exec', '-i', self.containers[role], *args, input_bytes=input_bytes, timeout=timeout)

    def sql(self, database, sql):
        return self.exec('postgres', 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'readiness', '-d', database, '-Atc', sql)

    def cleanup(self):
        rows = []
        for kind, identifier in reversed(self.resources):
            try:
                details = json.loads(docker(kind, 'inspect', identifier))[0]
                labels = details.get('Labels') or details.get('Config', {}).get('Labels') or {}
                if labels.get(LABEL) != self.run_id: raise RuntimeError('resource_ownership_mismatch')
                docker(kind, 'rm', *(['-f'] if kind=='container' else []), identifier)
                rows.append({'kind': kind, 'removed': True})
            except Exception: rows.append({'kind': kind, 'removed': False})
        return rows


def canonical(rows):
    return sorted(json.dumps(row, sort_keys=True, separators=(',', ':'), ensure_ascii=False) for row in rows)


def apply_synthetic_feedback_migration(fixture):
    """The protected backup predates Feedback; never migrate its restored DB.

    Only the fresh served database receives this reviewed additive migration.
    Its full SQL hash is reported, not inferred from a successful health check.
    """
    database = 'readiness_synthetic'
    if fixture.sql(database, 'SELECT current_database()').decode().strip() != database:
        raise RuntimeError('synthetic_migration_database_identity_mismatch')
    if fixture.sql(database, "SELECT to_regclass('public.\"Feedback\"') IS NULL").decode().strip() != 't':
        raise RuntimeError('synthetic_feedback_schema_not_empty')
    migration = FEEDBACK_MIGRATION.read_bytes()
    if not migration or len(migration) > 65536:
        raise RuntimeError('synthetic_feedback_migration_budget')
    fixture.exec('postgres', 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'readiness', '-d', database,
        input_bytes=b'BEGIN;\n'+migration+b'\nCOMMIT;\n')
    if fixture.sql(database, "SELECT to_regclass('public.\"Feedback\"') IS NOT NULL").decode().strip() != 't':
        raise RuntimeError('synthetic_feedback_migration_not_applied')
    return {'database': database, 'migration': FEEDBACK_MIGRATION.parent.name,
        'sql_sha256': hashlib.sha256(migration).hexdigest(), 'original_restore_modified': False,
        'additive_only': True}


def rehearse(args):
    images = [args.website_image, args.rollback_image, args.postgres_image, args.redis_image, args.caddy_image]
    validate_local(images)
    backup = Path(args.backup).resolve()
    if not backup.is_dir() or backup.stat().st_mode & 0o077: raise ValueError('Backup directory must be protected0700.')
    for name in ['website-before.dump', 'website-rows-before.json', 'dj-before.db', 'storage-mail-before.tar.gz']:
        source = backup/name
        if not source.is_file() or source.stat().st_mode & 0o077: raise ValueError('Protected backup artifact required.')
    if (backup/'website-rows-before.json').stat().st_size > 32 * 1024 * 1024:
        raise ValueError('Row snapshot exceeds the bounded32MiB verification budget.')
    report = plan(); report['scope'] = 'isolated_local_tls_restore_rollback'; report['images'] = dict(zip(['website','rollback','postgres','redis','caddy'], images))
    with tempfile.TemporaryDirectory(prefix='roro-readiness-private-') as folder:
        private = Path(folder); private.chmod(0o700); fixture = Fixture(private)
        report['run_id'] = fixture.run_id
        try:
            report['stage'] = 'restore_files_sqlite'
            report['storage_restore'] = restore_storage(backup/'storage-mail-before.tar.gz', private/'restored-files')
            report['sqlite_restore'] = restore_sqlite(backup/'dj-before.db', private/'restored-dj.db')
            certificates(private/'certs')
            # CA public cert and service key are read only by these labelled
            # containers, never globally trusted or copied to a browser.
            for item in (private/'certs').iterdir(): item.chmod(0o644 if item.suffix=='.pem' else 0o600)
            (private/'certs').chmod(0o755)  # Only inside the enclosing private0700 directory; CA/key stay0600.
            gateway_dir = private/'gateway'; gateway_dir.mkdir(mode=0o700)
            shutil.copyfile(TEMPLATES/'readiness-staging.Caddyfile.example', gateway_dir/'Caddyfile')
            network = docker('network', 'create', '--internal', '--subnet', '10.253.47.0/24', '--label', LABEL+'='+fixture.run_id, fixture.network).decode().strip()
            fixture.resources.append(('network', network))
            pg_volume, media, state = [fixture.volume(name) for name in ['pgdata','media','state']]
            password = secrets.token_hex(32)
            pg_env = private/'postgres.env'; pg_env.write_text(f'POSTGRES_USER=readiness\nPOSTGRES_PASSWORD={password}\nPOSTGRES_DB=readiness_restored\n'); pg_env.chmod(0o600)
            fixture.start('postgres', args.postgres_image, ['--ip','10.253.47.7','--network-alias','postgres','--env-file',str(pg_env),'-v',pg_volume+':/var/lib/postgresql/data'])
            deadline = time.monotonic()+60
            while True:
                # The image's temporary initialization server accepts Unix
                # sockets before its target database/final listener is ready.
                try: fixture.exec('postgres','pg_isready','-h','127.0.0.1','-U','readiness','-d','readiness_restored',timeout=5); break
                except Exception:
                    if time.monotonic()>deadline: raise RuntimeError('restore_database_not_ready')
                    time.sleep(.5)
            report['stage'] = 'postgres_restore'
            with (backup/'website-before.dump').open('rb') as source:
                result = subprocess.run(['docker','exec','-i',fixture.containers['postgres'],'pg_restore','--no-owner','--no-privileges','--exit-on-error','-U','readiness','-d','readiness_restored'], stdin=source, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=120)
                if result.returncode:
                    diagnostics = backup/'readiness-private-diagnostics-20261015'
                    diagnostics.mkdir(mode=0o700,exist_ok=True)
                    error_file = diagnostics/(fixture.run_id+'-postgres-restore.stderr')
                    descriptor = os.open(error_file, os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
                    with os.fdopen(descriptor,'wb') as saved: saved.write(result.stderr[:1024*1024])
                    report['private_restore_diagnostic_retained'] = True
                    raise RuntimeError('postgres_restore_failed')
            original = json.loads((backup/'website-rows-before.json').read_text())
            report['restored_asset_integrity'] = verify_asset_files(original.get('Asset',[]),private/'restored-files')
            for table, expected in original.items():
                if not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]*', table): raise ValueError('Unexpected backup table identifier.')
                found = json.loads(fixture.sql('readiness_restored',f'SELECT COALESCE(json_agg(to_jsonb(t)),\'[]\') FROM public."{table}" t'))
                if canonical(found) != canonical(expected): raise RuntimeError('restored_original_rows_mismatch')
            report['postgres_restore'] = {'original_tables_verified':len(original),'original_rows_verified':sum(len(rows) for rows in original.values()),'ownership_and_password_rows_unchanged':True}
            schema = fixture.exec('postgres','pg_dump','--schema-only','--no-owner','--no-privileges','-U','readiness','-d','readiness_restored')
            # The original-data restore container is removed BEFORE the served
            # stack starts. The new database receives definitions only; the app
            # cannot reach the private restored records even with its DB role.
            restored_pg = fixture.containers['postgres']
            docker('container','rm','-f',restored_pg)
            fixture.resources.remove(('container',restored_pg))
            synthetic_pg_volume = fixture.volume('synthetic-pgdata')
            pg_env.write_text(f'POSTGRES_USER=readiness\nPOSTGRES_PASSWORD={password}\nPOSTGRES_DB=readiness_synthetic\n')
            fixture.start('postgres', args.postgres_image, ['--ip','10.253.47.7','--network-alias','postgres','--env-file',str(pg_env),'-v',synthetic_pg_volume+':/var/lib/postgresql/data'])
            deadline = time.monotonic()+60
            while True:
                try: fixture.exec('postgres','pg_isready','-h','127.0.0.1','-U','readiness','-d','readiness_synthetic',timeout=5); break
                except Exception:
                    if time.monotonic()>deadline: raise RuntimeError('synthetic_database_not_ready')
                    time.sleep(.5)
            fixture.exec('postgres','psql','-X','-v','ON_ERROR_STOP=1','-U','readiness','-d','readiness_synthetic',input_bytes=schema)
            report['postgres_restore']['original_container_removed_before_serving'] = True
            report['stage'] = 'synthetic_additive_feedback_migration'
            report['synthetic_feedback_migration'] = apply_synthetic_feedback_migration(fixture)
            fixture.start('redis',args.redis_image,['--ip','10.253.47.8','--network-alias','redis'])
            fixture_script = Path(__file__).with_name('readiness_staging_fixture.mjs')
            website_env = private/'website.env'
            website_env.write_text('\n'.join(['NODE_ENV=production','APP_ENV=demo','APP_URL=https://website.readiness.test:18443',
                'AUTH_SECRET='+secrets.token_hex(32),'PAYMENT_WEBHOOK_SECRET='+secrets.token_hex(32),'PAYMENT_PROVIDER=simulated','EMAIL_DRIVER=file',
                'STORAGE_DRIVER=local','STORAGE_BUCKET=readiness-media','LOCAL_STORAGE_DIR=/app/.storage','DATABASE_POOL_MAX=2',
                f'DATABASE_URL=postgresql://readiness:{password}@postgres:5432/readiness_synthetic','REDIS_URL=redis://redis:6379',
                'NODE_EXTRA_CA_CERTS=/certs/ca.pem','RORO_DJ_BETA_MODE=true','RORO_DJ_COPILOT_ENABLED=false',
                'RORO_DJ_WEBSITE_ORIGINS=https://website.readiness.test:18443','RORO_DJ_UPSTREAM_ORIGIN=https://copilot.readiness.test:18444',
                'RORO_DJ_BRIDGE_SECRET='+secrets.token_hex(32)])+'\n'); website_env.chmod(0o600)
            # Initialize only fresh labelled volumes; no host files are chowned.
            initializer = fixture.start('volume-init',args.website_image,['--user','0','-v',media+':/app/.storage','-v',state+':/readiness'],
                entrypoint='sh',tail=['-c','chown -R node:node /app/.storage /readiness'])
            if docker('wait',initializer).decode().strip() != '0': raise RuntimeError('private_volume_initialization_failed')
            app_extra = ['--ip','10.253.47.4','--network-alias','app','--env-file',str(website_env),'-v',media+':/app/.storage','-v',state+':/readiness',
                '-v',str(private/'certs')+':/certs:ro','-v',str(fixture_script)+':/readiness-fixture.mjs:ro']
            fixture.start('app',args.website_image,app_extra)
            fixture.start('gateway',args.caddy_image,['--ip','10.253.47.3','--network-alias','website.readiness.test','--network-alias','copilot.readiness.test',
                '-v',str(gateway_dir)+':/etc/caddy:ro','-v',str(private/'certs')+':/certs:ro'])
            deadline=time.monotonic()+90
            while True:
                try: fixture.exec('app','node','-e',"fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))",timeout=5); break
                except Exception:
                    if time.monotonic()>deadline: raise RuntimeError('website_not_ready')
                    time.sleep(.5)
            def run(mode):
                return json.loads(fixture.exec('app','node','--import','tsx','--conditions=react-server','/readiness-fixture.mjs',mode,timeout=90))
            report['stage']='synthetic_tls_website'
            report['synthetic_fixture']=run('seed'); report['https']=run('first'); report['accepted_before_rollback']=run('readback')
            report['isolation']={'internal_network':json.loads(docker('network','inspect',fixture.network))[0]['Internal'],
                'published_ports':sum(len(json.loads(docker('container','inspect',identifier))[0].get('HostConfig',{}).get('PortBindings') or {}) for identifier in fixture.containers.values() if identifier!=initializer),
                'original_rows_served':0,'real_providers':False,'ai_requests':0}
            report['stage']='contained_code_config_rollback'
            disabled = (TEMPLATES/'readiness-staging.Caddyfile.example').read_text().replace('    handle /api/dj-bot/* {\n', '    handle /api/dj-bot/* {\n        header Cache-Control no-store\n        respond 503\n')
            # Replace the whole handle, not an unreachable response followed by
            # a proxy that Caddy could order before it.
            disabled = re.sub(r'    handle /api/dj-bot/\* \{.*?\n    \}\n', '    handle /api/dj-bot/* {\n        header Cache-Control no-store\n        respond 503\n    }\n', disabled, flags=re.S)
            (gateway_dir/'Caddyfile').write_text(disabled)
            fixture.exec('gateway','caddy','reload','--config','/etc/caddy/Caddyfile',timeout=15)
            old=fixture.containers['app']; docker('container','rm','-f',old); fixture.resources.remove(('container',old))
            fixture.start('app',args.rollback_image,app_extra)
            deadline=time.monotonic()+90
            while True:
                try: fixture.exec('app','node','-e',"fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))",timeout=5); break
                except Exception:
                    if time.monotonic()>deadline: raise RuntimeError('rollback_image_not_ready')
                    time.sleep(.5)
            report['rollback_https']=run('rollback'); report['accepted_after_rollback']=run('readback')
            report['rollback']={'database_rewound':False,'additive_schema_dropped':False,'copilot_held_disabled':True,
                'same_database_media_and_sessions':True,'accepted_feedback_preserved':True,
                'financial_proof':'seeded simulated PAID row preservation only; no actual payment workflow',
                'conversation_rollback':'unverified; no Copilot API or inference request in this rehearsal'}
            report['functional_pass']=True
        except Exception as error:
            report['functional_pass']=False; report['failure_category']=type(error).__name__
            if isinstance(error, FixtureProbeFailure): report['probe_failure'] = error.proof
            if isinstance(error,RuntimeError) and re.fullmatch('[a-z_]+',str(error)): report['failure_detail']=str(error)
        finally:
            report['cleanup']=fixture.cleanup()
    report['private_fixture_directory_removed']=True
    report['recorded_at_utc']=datetime.now(timezone.utc).isoformat()
    report['functional_pass']=report.get('functional_pass',False) and all(row['removed'] for row in report.get('cleanup',[]))
    return report


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--execute-local',action='store_true')
    for name in ['website-image','rollback-image','postgres-image','redis-image','caddy-image','backup','output']: parser.add_argument('--'+name)
    args=parser.parse_args()
    result=rehearse(args) if args.execute_local else plan()
    text=json.dumps(result,indent=2)
    if args.output: Path(args.output).write_text(text+'\n')
    print(text)
    return 0 if not args.execute_local or result['functional_pass'] else 1


if __name__=='__main__': raise SystemExit(main())
