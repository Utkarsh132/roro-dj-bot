"""Optional real Docker context proof using only tiny synthetic files.

No current website data is sent to the daemon. Copy only its ignore rules into
a fresh temp fixture and inspect a scratch image built without network/base pull.
"""
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import tarfile
from uuid import uuid4

import pytest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('small_server_context', ROOT / 'backend/scripts/small_server_fixture.py')
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)


@pytest.mark.skipif(os.environ.get('RORO_RUN_DOCKER_CONTEXT_TEST') != '1', reason='Opt-in local Docker scratch-image integration test.')
def test_docker_engine_excludes_private_backup_env_logs_but_keeps_required_assets(tmp_path):
    runner.verify_local_daemon()
    identifier = uuid4().hex
    tag = 'roro-context-audit:' + identifier
    label = 'roro.docker-context.audit'
    (tmp_path / '.dockerignore').write_text((ROOT / 'main website/.dockerignore').read_text())
    private = ['.env', '.env.production', '.env.staging', '.local/worker.log',
        'backups/live-database.dump', 'backups/server-original-config/production.env',
        'backups/live-media.tar.gz', 'nested/backups/private.tar.gz', 'root-private.tar.gz',
        'root-private.zip', 'private.sqlite', 'private.db-wal', 'secret.log',
        'test-results/session.json', 'playwright-report/index.html', 'coverage/coverage.json',
        'SPICE + Part B_Approval Letter_AC6102132.pdf', 'peek9.mjs']
    public = ['public/brand/loop.mp4', 'public/font.woff2', 'public/synthetic-pack.zip',
        'src/lib/licence-templates.ts', 'content/blog/synthetic.md',
        'prisma/migrations/20261013_test/migration.sql', '.env.example', '.env.production.example']
    for relative in private + public:
        path = tmp_path / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text('SYNTHETIC_PRIVATE_BACKUP' if relative in private else 'synthetic-public-or-required-template')
    (tmp_path / 'Dockerfile').write_text(f'FROM scratch\nLABEL {label}="{identifier}"\nCOPY . /fixture/\n')
    created = False
    try:
        subprocess.run(['docker', 'build', '--network=none', '--quiet', '-t', tag, str(tmp_path)], check=True,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=90)
        created = True
        result = subprocess.run(['docker', 'image', 'save', tag], check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30)
        assert len(result.stdout) < 1024 * 1024
        names, layer_bytes = set(), []
        with tarfile.open(fileobj=io.BytesIO(result.stdout)) as image:
            for entry in image:
                if entry.isfile():
                    payload = image.extractfile(entry).read()
                    try:
                        with tarfile.open(fileobj=io.BytesIO(payload)) as layer:
                            names.update(item.name.lstrip('./') for item in layer)
                        layer_bytes.append(payload)
                    except tarfile.ReadError: pass
        assert all('fixture/' + relative not in names for relative in private)
        assert all('fixture/' + relative in names for relative in public)
        assert all(b'SYNTHETIC_PRIVATE_BACKUP' not in payload for payload in layer_bytes)
    finally:
        if created:
            info = json.loads(runner.docker('image', 'inspect', tag))[0]
            assert info['Config']['Labels'][label] == identifier
            runner.docker('image', 'rm', tag)
