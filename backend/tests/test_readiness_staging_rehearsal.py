import importlib.util
import io
import json
from pathlib import Path
import socket
import sqlite3
import ssl
import subprocess
import sys
import tarfile
import threading

import pytest

script = Path(__file__).resolve().parents[1] / 'scripts/readiness_staging_rehearsal.py'
spec = importlib.util.spec_from_file_location('readiness_staging_rehearsal', script)
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)


def test_plan_is_nonexecuting_and_separates_unresolved_device_host_domain_gates(monkeypatch):
    monkeypatch.setattr(runner, 'docker', lambda *a, **k: pytest.fail('Plan must never contact Docker.'))
    value = runner.plan()
    assert value['production_contact'] is False
    assert value['limits']['active_ai_generations'] == value['limits']['public_ports'] == 0
    assert value['actual_staging_domain'] == value['inference_host'] == 'not_selected'
    assert 'tablet' in value['physical_devices']


def test_command_exports_only_safe_fixture_assertions_not_private_exception_text(monkeypatch):
    private = 'synthetic-private-payload-not-for-report'
    proof = {'readiness_fixture_failure':True,'category':'owned_private_bytes_mismatch',
        'completed_checks':['real_database_health'],'private':private}
    monkeypatch.setattr(runner.subprocess,'run',lambda *a,**k: subprocess.CompletedProcess(a,1,b'',
        (private+'\n'+json.dumps(proof)).encode()))
    with pytest.raises(runner.FixtureProbeFailure) as caught: runner.command(['fixture'])
    assert caught.value.proof == {'category':'owned_private_bytes_mismatch','completed_checks':['real_database_health']}
    assert private not in str(caught.value) and private not in json.dumps(caught.value.proof)


def test_command_refuses_unstructured_or_unsafe_fixture_diagnostics(monkeypatch):
    monkeypatch.setattr(runner.subprocess,'run',lambda *a,**k: subprocess.CompletedProcess(a,1,b'',
        b'{"readiness_fixture_failure":true,"category":"private payload","completed_checks":[]}'))
    with pytest.raises(RuntimeError,match='^isolated_command_failed$'): runner.command(['fixture'])


@pytest.mark.parametrize('value', ['caddy:latest', '', 'sha256:wrong', 'https://example.com/image'])
def test_tags_pulls_and_bad_image_ids_are_refused_before_daemon_contact(value, monkeypatch):
    monkeypatch.setattr(runner, 'docker', lambda *a, **k: pytest.fail('Invalid images must fail before Docker.'))
    with pytest.raises(ValueError): runner.validate_local([value])


@pytest.mark.parametrize('endpoint', ['tcp://127.0.0.1:2375', 'ssh://remote', 'https://remote:2376'])
def test_only_local_unix_daemon_allowed(endpoint, monkeypatch):
    monkeypatch.setattr(runner, 'docker', lambda *a, **k: endpoint.encode())
    with pytest.raises(ValueError): runner.validate_local(['sha256:'+'a'*64])


@pytest.mark.parametrize('path', ['/etc/passwd', '../private', 'safe/../../private', 'safe\\private'])
def test_restore_paths_cannot_escape_protected_directory(path):
    with pytest.raises(ValueError): runner.safe_member(path)


def archive(path, entries):
    with tarfile.open(path, 'w:gz') as target:
        for name, content in entries:
            item = tarfile.TarInfo(name); item.size = len(content)
            target.addfile(item, io.BytesIO(content))


def test_streamed_storage_restore_matches_actual_bytes_and_does_not_touch_neighbor(tmp_path):
    source = tmp_path/'backup.tar.gz'; content = b'synthetic private tone' * 65536
    archive(source, [('storage/owner-a/tone.wav', content), ('mail/synthetic.json', b'{}')])
    untouched = tmp_path/'existing-private-file'; untouched.write_bytes(b'preserve')
    report = runner.restore_storage(source, tmp_path/'restored')
    assert report['files_verified'] == 2 and report['changed_files'] == 0
    assert (tmp_path/'restored/storage/owner-a/tone.wav').read_bytes() == content
    assert untouched.read_bytes() == b'preserve'
    assert (tmp_path/'restored/storage/owner-a/tone.wav').stat().st_mode & 0o077 == 0


def test_links_are_not_restored_even_when_named_inside_root(tmp_path):
    source = tmp_path/'link.tar.gz'
    with tarfile.open(source, 'w:gz') as target:
        item = tarfile.TarInfo('storage/link'); item.type = tarfile.SYMTYPE; item.linkname = '../../outside'
        target.addfile(item)
    with pytest.raises(ValueError): runner.restore_storage(source, tmp_path/'restored')


def test_ready_asset_bytes_are_checked_and_unknown_baseline_references_remain_unmodified(tmp_path):
    import copy
    import hashlib
    folder=tmp_path/'main website/.storage/bucket'; folder.mkdir(parents=True)
    data=b'synthetic-only'; (folder/'tone.wav').write_bytes(data)
    rows=[{'status':'READY','storageBucket':'bucket','storageKey':'tone.wav','byteSize':len(data),'sha256':hashlib.sha256(data).hexdigest()},
        {'status':'READY','storageBucket':'external-or-missing','storageKey':'unknown.wav','byteSize':10,'sha256':'0'*64},
        {'status':'UPLOADING','storageBucket':'bucket','storageKey':'pending.wav'}]
    before=copy.deepcopy(rows)
    result=runner.verify_asset_files(rows,tmp_path)
    assert result['ready_references_checked']==2 and result['stored_bytes_matching_rows']==1
    assert result['unresolved_ready_references']==1 and rows==before
    (folder/'tone.wav').write_bytes(b'different')
    with pytest.raises(RuntimeError,match='restored_ready_asset_bytes_mismatch'): runner.verify_asset_files(rows,tmp_path)


def test_restore_has_a_total_byte_budget_before_writing(tmp_path,monkeypatch):
    source=tmp_path/'bounded.tar.gz'; archive(source,[('too-large.bin',b'0123456789')])
    monkeypatch.setattr(runner,'MAX_RESTORE_BYTES',5)
    with pytest.raises(ValueError,match='bound'): runner.restore_storage(source,tmp_path/'restored')
    assert not (tmp_path/'restored/too-large.bin').exists()


def test_sqlite_backup_ownership_conversation_and_new_accepted_write_survive(tmp_path):
    source, restored = tmp_path/'source.db', tmp_path/'restored.db'
    with sqlite3.connect(source) as connection:
        connection.executescript('CREATE TABLE users(id TEXT PRIMARY KEY); CREATE TABLE messages(id INTEGER PRIMARY KEY, owner TEXT REFERENCES users(id), body TEXT);')
        connection.executemany('INSERT INTO users VALUES(?)', [('synthetic-a',), ('synthetic-b',)])
        connection.execute('INSERT INTO messages VALUES(1,?,?)', ('synthetic-a', 'synthetic accepted reply'))
    before = source.read_bytes()
    report = runner.restore_sqlite(source, restored)
    assert report['original_rows_verified'] == 3 and report['ownership_rows_unchanged']
    with sqlite3.connect(restored) as connection:
        connection.execute('INSERT INTO messages VALUES(2,?,?)', ('synthetic-b', 'new accepted reply after backup'))
        assert connection.execute('SELECT count(*) FROM messages').fetchone()[0] == 2
    assert source.read_bytes() == before


def test_foreign_resource_labels_never_allow_deletion(tmp_path, monkeypatch):
    fixture = runner.Fixture(tmp_path); fixture.resources = [('container', 'unrelated')]
    calls = []
    def fake(*args, **kwargs):
        calls.append(args)
        return json.dumps([{'Config': {'Labels': {runner.LABEL: 'another-run'}}}]).encode()
    monkeypatch.setattr(runner, 'docker', fake)
    assert fixture.cleanup() == [{'kind': 'container', 'removed': False}]
    assert all('rm' not in args for args in calls)


def test_feedback_migration_targets_only_fresh_synthetic_database_and_exact_additive_sql():
    class GuardedFixture:
        def __init__(self): self.calls = []
        def sql(self, database, query):
            self.calls.append(('sql', database, query))
            return b'readiness_synthetic\n' if query == 'SELECT current_database()' else b't\n'
        def exec(self, *args, **kwargs): self.calls.append(('exec', args, kwargs)); return b''
    fixture = GuardedFixture()
    original_sql = runner.FEEDBACK_MIGRATION.read_bytes()
    result = runner.apply_synthetic_feedback_migration(fixture)
    assert result['database'] == 'readiness_synthetic' and result['original_restore_modified'] is False
    assert runner.FEEDBACK_MIGRATION.read_bytes() == original_sql
    mutations = [row for row in fixture.calls if row[0] == 'exec']
    assert len(mutations) == 1
    assert mutations[0][1][-2:] == ('-d', 'readiness_synthetic')
    assert mutations[0][2]['input_bytes'] == b'BEGIN;\n'+original_sql+b'\nCOMMIT;\n'
    assert all(row[1] == 'readiness_synthetic' for row in fixture.calls if row[0] == 'sql')


@pytest.mark.parametrize('identity,empty', [('readiness_restored', 't'), ('readiness_synthetic', 'f')])
def test_feedback_migration_refuses_original_database_or_existing_table_before_any_write(identity, empty):
    class RefusedFixture:
        def sql(self, database, query): return (identity if query == 'SELECT current_database()' else empty).encode()
        def exec(self, *args, **kwargs): pytest.fail('Refused schema must never be changed.')
    with pytest.raises(RuntimeError): runner.apply_synthetic_feedback_migration(RefusedFixture())


def test_actual_tls_chain_and_hostname_validation_without_global_trust(tmp_path):
    runner.certificates(tmp_path/'certs')
    server = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    server.load_cert_chain(tmp_path/'certs/service.pem', tmp_path/'certs/service.key')
    listener = socket.socket(); listener.bind(('127.0.0.1', 0)); listener.listen(3)
    def serve():
        for _ in range(3):
            raw, _address = listener.accept()
            try:
                with server.wrap_socket(raw, server_side=True) as secured: secured.sendall(b'synthetic_tls_verified')
            except ssl.SSLError: raw.close()
        listener.close()
    thread = threading.Thread(target=serve, daemon=True); thread.start()
    trusted = ssl.create_default_context(cafile=str(tmp_path/'certs/ca.pem'))
    with socket.create_connection(listener.getsockname(), timeout=5) as raw:
        with trusted.wrap_socket(raw, server_hostname='website.readiness.test') as secured:
            assert secured.recv(64) == b'synthetic_tls_verified'
    with socket.create_connection(listener.getsockname(), timeout=5) as raw:
        with pytest.raises(ssl.SSLCertVerificationError): trusted.wrap_socket(raw, server_hostname='wrong.readiness.test')
    with socket.create_connection(listener.getsockname(), timeout=5) as raw:
        with pytest.raises(ssl.SSLCertVerificationError): ssl.create_default_context().wrap_socket(raw, server_hostname='website.readiness.test')
    thread.join(5)
    assert not thread.is_alive()


def test_templates_keep_internal_https_private_keys_exact_peers_and_real_auth_authority():
    compose = (runner.TEMPLATES/'readiness-staging.compose.example.yml').read_text()
    caddy = (runner.TEMPLATES/'readiness-staging.Caddyfile.example').read_text()
    env = (runner.TEMPLATES/'readiness-staging.env.example').read_text()
    assert 'ports:' not in compose and 'internal: true' in compose
    assert 'pull_policy: never' in compose and '.env\n' not in compose
    assert '10.253.47.6/32' in caddy and '10.253.47.4/32' in caddy
    assert 'X-Roro-Client-IP {remote_host}' in caddy
    assert 'strict_sni_host on' in caddy
    assert 'tls_insecure_skip_verify' not in caddy
    assert 'RORO_DJ_BETA_MODE=true' in env and 'RORODJ_BETA_WEBSITE_AUTH_REQUIRED=true' in env
