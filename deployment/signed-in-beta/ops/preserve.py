#!/usr/bin/env python3
"""Explicit protected backup and NEW-loopback-restore tools; no deployment.

No action runs on import. No credentials or private rows are printed. PostgreSQL
clients use a protected PGSERVICEFILE, not passwords/URLs in process arguments.
The restore operation refuses any nonempty or non-loopback target and never
offers --clean, reset, seed, database creation/deletion or an in-place restore.
"""
from __future__ import annotations

import argparse
import configparser
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import stat
import subprocess
import tarfile
import tempfile


class Refused(RuntimeError):
    pass


def need(value, reason):
    if not value:
        raise Refused(reason)


def sha(path):
    h = hashlib.sha256()
    with Path(path).open('rb') as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()


def private_file(path):
    p = Path(path).expanduser().absolute()
    need(p.resolve(strict=True) == p and p.is_file() and not p.is_symlink(), 'owned_regular_file_required')
    s = p.stat()
    need(s.st_uid == os.getuid() and not s.st_mode & 0o077, 'protected_owner_only_file_required')
    return p


def new_private_dir(path):
    p = Path(path).expanduser().absolute()
    need(not p.exists() and not p.is_symlink(), 'new_output_directory_required')
    # Backups must never become an accidental part of a release/build context.
    need('upload-ready' not in p.parts, 'backup_inside_release_refused')
    p.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    need(p.parent.resolve() == p.parent, 'symlink_output_parent_refused')
    p.mkdir(mode=0o700)
    return p


def write_json(path, value):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w') as f:
        json.dump(value, f, sort_keys=True, indent=2)
        f.write('\n')


def service(path, name):
    path = private_file(path)
    need(re.fullmatch(r'[A-Za-z][A-Za-z0-9_-]{0,63}', name or ''), 'explicit_service_name_required')
    c = configparser.ConfigParser(interpolation=None)
    c.read(path)
    need(name in c, 'named_service_missing')
    v = dict(c[name])
    need(all(v.get(k) for k in ('host', 'port', 'dbname', 'user')), 'service_authority_fields_required')
    need(v['port'].isdigit() and 0 < int(v['port']) < 65536, 'service_port_invalid')
    need(not any(k in v for k in ('passfile', 'service', 'servicefile', 'hostaddr')), 'ambiguous_service_authority_refused')
    return path, v


def environment(service_file, *, readonly=True):
    e = {k: os.environ[k] for k in ('PATH', 'HOME', 'USER', 'LANG', 'LC_ALL', 'SYSTEMROOT') if k in os.environ}
    e.update(PGSERVICEFILE=str(service_file), PGCONNECT_TIMEOUT='5', PGCLIENTENCODING='UTF8',
             PGOPTIONS='-c timezone=UTC -c bytea_output=hex -c statement_timeout=300000'
                       + (' -c default_transaction_read_only=on' if readonly else ''))
    return e


def client(binary):
    p = shutil.which(binary)
    need(p is not None, 'postgres_client_missing_' + binary)
    return p


def invoke(argv, env, *, output=None, input_file=None, timeout=330):
    # Errors may contain database details; retain them only in private output.
    with tempfile.TemporaryFile() as err:
        proc = subprocess.run(argv, env=env, stdin=input_file or subprocess.DEVNULL,
                              stdout=output or subprocess.PIPE, stderr=err, timeout=timeout)
        need(proc.returncode == 0, 'postgres_command_failed')
        return proc.stdout if output is None else None


def query(service_file, name, sql, *, readonly=True):
    raw = invoke([client('psql'), '--no-psqlrc', '--quiet', '--tuples-only', '--no-align',
                  '--set=ON_ERROR_STOP=1', '--dbname=service=' + name, '--command', sql],
                 environment(service_file, readonly=readonly))
    need(len(raw) <= 1024 * 1024, 'metadata_response_limit_exceeded')
    return raw.decode().strip()


def quote_identifier(value):
    need(isinstance(value, str) and value and '\x00' not in value, 'invalid_table_identifier')
    return '"' + value.replace('"', '""') + '"'


def checked_authority(service_file, name, expected):
    actual = json.loads(query(service_file, name,
        "SELECT json_build_object('database',current_database(),'user',session_user,"
        "'server_version_num',current_setting('server_version_num'))::text"))
    need(actual['database'] == expected['dbname'] and actual['user'] == expected['user'],
         'connected_database_authority_mismatch')
    return actual


def pg_manifest(service_file, name):
    """Stream every public table through a hasher; never retain/print its rows.

    Quiesce writers for a preservation comparison. pg_dump itself is consistent,
    but independent fingerprints deliberately fail if intervening writes occur.
    """
    tables = json.loads(query(service_file, name,
        "SELECT COALESCE(json_agg(tablename ORDER BY tablename),'[]'::json) "
        "FROM pg_tables WHERE schemaname='public'"))
    need(isinstance(tables, list) and len(tables) <= 4096, 'table_inventory_limit_exceeded')
    out = {}
    for table in tables:
        sql = ('COPY (SELECT row_to_json(t)::text FROM public.' + quote_identifier(table)
               + ' t ORDER BY row_to_json(t)::text COLLATE "C") TO STDOUT')
        h = hashlib.sha256()
        # TemporaryFile is unlinked/owner-only; subprocess pipe draining has no
        # unbounded row list or capture_output allocation.
        with tempfile.TemporaryFile() as rows:
            invoke([client('psql'), '--no-psqlrc', '--quiet', '--set=ON_ERROR_STOP=1',
                    '--dbname=service=' + name, '--command', sql], environment(service_file), output=rows)
            rows.seek(0)
            count = size = 0
            for chunk in iter(lambda: rows.read(1024 * 1024), b''):
                h.update(chunk); size += len(chunk); count += chunk.count(b'\n')
        out[table] = {'rows': count, 'serialized_bytes': size, 'sha256': h.hexdigest()}
    return out


def tree_manifest(root):
    root = Path(root).expanduser().absolute()
    need(root.resolve(strict=True) == root and root.is_dir() and not root.is_symlink(), 'regular_media_directory_required')
    rows = {}
    for base, dirs, files in os.walk(root, followlinks=False):
        for name in dirs + files:
            p = Path(base) / name
            need(not p.is_symlink(), 'media_symlink_refused')
        for name in files:
            p = Path(base) / name
            need(p.is_file(), 'media_special_file_refused')
            rows[str(p.relative_to(root))] = {'bytes': p.stat().st_size, 'sha256': sha(p)}
    return rows


def sqlite_manifest(path):
    result = {}
    with sqlite3.connect(Path(path).as_uri() + '?mode=ro', uri=True) as c:
        need(c.execute('PRAGMA integrity_check').fetchone()[0] == 'ok', 'sqlite_integrity_failed')
        need(c.execute('PRAGMA foreign_key_check').fetchone() is None, 'sqlite_foreign_keys_failed')
        for name, in c.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"):
            fields = [row[1] for row in c.execute('PRAGMA table_info(' + quote_identifier(name) + ')')]
            order = ','.join(quote_identifier(field) for field in fields)
            h, count = hashlib.sha256(), 0
            for row in c.execute('SELECT * FROM ' + quote_identifier(name) + ' ORDER BY ' + order):
                data = json.dumps(tuple(row), default=lambda x: {'hex': x.hex()},
                                  ensure_ascii=False, separators=(',', ':')).encode()
                h.update(data); h.update(b'\n'); count += 1
            result[name] = {'rows': count, 'sha256': h.hexdigest()}
    return result


def sqlite_copy(source, target):
    source = private_file(source)
    need(not target.exists() and source != target, 'new_sqlite_destination_required')
    fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600); os.close(fd)
    with sqlite3.connect(source.as_uri() + '?mode=ro', uri=True) as a, sqlite3.connect(target) as b:
        a.backup(b)
    need(sqlite_manifest(source) == sqlite_manifest(target), 'sqlite_copy_digest_mismatch')
    return sqlite_manifest(target)


def backup(args):
    need(args.writers_quiesced, 'explicit_writer_quiescence_attestation_required')
    sf, authority = service(args.service_file, args.service)
    checked_authority(sf, args.service, authority)
    out = new_private_dir(args.output)
    need(not Path(out).is_relative_to(Path(args.media).expanduser().absolute()), 'backup_inside_media_refused')
    before_db, before_media = pg_manifest(sf, args.service), tree_manifest(args.media)
    configurations = [private_file(p) for p in args.config]
    before_config = {str(p): sha(p) for p in configurations}
    dump = out / 'website.pgdump'
    fd = os.open(dump, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'wb') as f:
        invoke([client('pg_dump'), '--format=custom', '--no-owner', '--no-acl',
                '--dbname=service=' + args.service], environment(sf), output=f)
    media_tar = out / 'media.tar'
    fd = os.open(media_tar, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'wb') as f, tarfile.open(fileobj=f, mode='w|') as archive:
        for relative in sorted(before_media):
            archive.add(Path(args.media) / relative, arcname=relative, recursive=False)
    config_dir = out / 'config'; config_dir.mkdir(mode=0o700)
    config_rows = []
    for i, source in enumerate(configurations):
        target = config_dir / (str(i) + '-' + source.name)
        fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, 'wb') as f, source.open('rb') as src:
            shutil.copyfileobj(src, f, 1024 * 1024)
        config_rows.append({'source': str(source), 'backup': str(target.relative_to(out)), 'sha256': sha(target)})
    api = sqlite_copy(args.copilot_sqlite, out / 'copilot.db') if args.copilot_sqlite else None
    need(before_db == pg_manifest(sf, args.service) and before_media == tree_manifest(args.media)
         and before_config == {str(p): sha(p) for p in configurations}, 'source_changed_during_backup')
    manifest = {'schema': 'roro.protected-backup.v1', 'created_at_utc': datetime.now(timezone.utc).isoformat(),
        'service_authority': {k: authority[k] for k in ('host', 'port', 'dbname', 'user')},
        'writers_quiesced_operator_attestation': True, 'database': before_db, 'media': before_media,
        'config': config_rows, 'copilot': api, 'dump_sha256': sha(dump), 'media_archive_sha256': sha(media_tar),
        'production_restore_verified': False, 'off_host_copy_verified': False}
    write_json(out / 'backup-manifest.json', manifest)
    return {'backup_created': True, 'private_output': str(out), 'database_tables': len(before_db),
            'media_files': len(before_media), 'restore_verified': False, 'off_host_copy_verified': False}


def safe_extract(archive, destination, expected):
    with tarfile.open(archive, 'r:') as handle:
        members = handle.getmembers()
        need({m.name for m in members} == set(expected) and len(members) == len(expected), 'archive_manifest_mismatch')
        for member in members:
            name = Path(member.name)
            need(member.isfile() and not name.is_absolute() and '..' not in name.parts
                 and member.size == expected[member.name]['bytes'], 'unsafe_media_archive_member')
            target = destination / name; target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, 'wb') as f, handle.extractfile(member) as source:
                shutil.copyfileobj(source, f, 1024 * 1024)
            need(sha(target) == expected[member.name]['sha256'], 'restored_media_hash_mismatch')


def restore_new(args):
    folder = private_file(Path(args.backup) / 'backup-manifest.json').parent
    manifest = json.loads((folder / 'backup-manifest.json').read_text())
    need(manifest.get('schema') == 'roro.protected-backup.v1', 'backup_schema_required')
    sf, target = service(args.service_file, args.service)
    need(target['host'] in {'127.0.0.1', 'localhost', '::1'}
         and re.fullmatch(r'roro_restore_[a-z0-9_]{8,80}', target['dbname']), 'new_loopback_rehearsal_target_required')
    need({k: target[k] for k in ('host', 'port', 'dbname')} !=
         {k: manifest['service_authority'][k] for k in ('host', 'port', 'dbname')}, 'source_database_restore_refused')
    checked_authority(sf, args.service, target)
    need(query(sf, args.service, "SELECT count(*) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema')") == '0',
         'restore_target_not_empty')
    need(sha(private_file(folder / 'website.pgdump')) == manifest['dump_sha256']
         and sha(private_file(folder / 'media.tar')) == manifest['media_archive_sha256'], 'backup_checksum_mismatch')
    out = new_private_dir(args.output)
    invoke([client('pg_restore'), '--exit-on-error', '--no-owner', '--no-acl',
            '--dbname=service=' + args.service, str(folder / 'website.pgdump')], environment(sf, readonly=False))
    need(pg_manifest(sf, args.service) == manifest['database'], 'restored_database_digest_mismatch')
    media = out / 'media'; media.mkdir(mode=0o700)
    safe_extract(folder / 'media.tar', media, manifest['media'])
    api = sqlite_copy(folder / 'copilot.db', out / 'copilot.db') if manifest.get('copilot') is not None else None
    need(api == manifest.get('copilot'), 'restored_copilot_digest_mismatch')
    for row in manifest['config']:
        relative = Path(row['backup'])
        need(not relative.is_absolute() and '..' not in relative.parts, 'unsafe_config_backup_path')
        need(sha(private_file(folder / row['backup'])) == row['sha256'], 'backup_configuration_changed')
    result = {'schema': 'roro.isolated-restore.v1', 'verified': True, 'database_tables': len(manifest['database']),
        'media_files': len(manifest['media']), 'copilot_verified': api is not None,
        'target_kind': 'new_empty_loopback_rehearsal_database', 'production_restore_verified': False,
        'configuration': 'Backup bytes verified only; credentials/config not installed or activated.',
        'accounts_password_hashes_ownership_conversations': 'All backed-up public table row digests matched.'}
    write_json(out / 'restore-receipt.json', result)
    return result


def inventory(args):
    sf, authority = service(args.service_file, args.service)
    actual = checked_authority(sf, args.service, authority)
    out = new_private_dir(args.output)
    db = pg_manifest(sf, args.service)
    media = tree_manifest(args.media)
    configs = [private_file(path) for path in args.config]
    value = {'schema': 'roro.private-inventory.v1', 'at_utc': datetime.now(timezone.utc).isoformat(),
        'connected_authority': actual, 'service_authority': {k: authority[k] for k in ('host', 'port', 'dbname', 'user')},
        'database': db, 'media': media, 'config': {str(p): sha(p) for p in configs},
        'production_verified': False, 'consistent_cross_resource_snapshot': False,
        'operator_followup': 'Inventory exact images, Compose/volume IDs, object storage/versioning, Redis/legacy queues and pending migrations before any change.'}
    write_json(out / 'inventory.json', value)
    return {'inventory_written': True, 'private_output': str(out), 'database_tables': len(db),
            'media_files': len(media), 'production_verified': False}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest='action', required=True)
    i = sub.add_parser('inventory')
    i.add_argument('--service-file', required=True); i.add_argument('--service', required=True)
    i.add_argument('--media', required=True); i.add_argument('--config', action='append', required=True)
    i.add_argument('--output', required=True)
    b = sub.add_parser('backup')
    b.add_argument('--service-file', required=True); b.add_argument('--service', required=True)
    b.add_argument('--media', required=True); b.add_argument('--config', action='append', required=True)
    b.add_argument('--copilot-sqlite'); b.add_argument('--output', required=True)
    b.add_argument('--writers-quiesced', action='store_true')
    r = sub.add_parser('restore-new')
    r.add_argument('--backup', required=True); r.add_argument('--service-file', required=True)
    r.add_argument('--service', required=True); r.add_argument('--output', required=True)
    a = p.parse_args()
    try:
        action = {'backup': backup, 'restore-new': restore_new, 'inventory': inventory}[a.action]
        print(json.dumps(action(a), sort_keys=True))
    except (Refused, OSError, ValueError, sqlite3.Error, subprocess.SubprocessError, tarfile.TarError) as e:
        # Do not echo command output, DSNs, database errors or private paths.
        print(json.dumps({'verified': False, 'category': str(e) if isinstance(e, Refused) else type(e).__name__,
                          'partial_artifacts_retained': True}))
        raise SystemExit(1)


if __name__ == '__main__':
    main()
