"""Synthetic-only backup/restore and fail-closed operational guard checks."""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import sqlite3
import tarfile
import tempfile
import unittest
from unittest.mock import patch

BASE = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('beta_preserve', BASE / 'ops/preserve.py')
p = importlib.util.module_from_spec(spec); spec.loader.exec_module(p)


class Preservation(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='roro-synthetic-preservation-')
        self.root = Path(self.tmp.name).resolve(); self.root.chmod(0o700)
        self.service = self.root / 'pg_service.conf'
        self.service.write_text('[source]\nhost=127.0.0.1\nport=5432\ndbname=roro_synthetic\nuser=test\n'
                                '[target]\nhost=127.0.0.1\nport=5432\ndbname=roro_restore_synthetic123\nuser=test\n')
        self.service.chmod(0o600)
        self.media = self.root / 'media'; self.media.mkdir()
        (self.media / 'synthetic.wav').write_bytes(b'RIFF-synthetic-audio-bytes')
        self.config = self.root / 'website.env'; self.config.write_text('AUTH_SECRET=synthetic-not-real\n'); self.config.chmod(0o600)
        self.db = self.root / 'copilot.db'
        with sqlite3.connect(self.db) as c:
            c.executescript('CREATE TABLE users(id TEXT PRIMARY KEY,password_hash TEXT);'
                'CREATE TABLE messages(id INTEGER PRIMARY KEY,owner TEXT,body TEXT,sources TEXT);')
            c.execute('INSERT INTO users VALUES(?,?)', ('immutable-synthetic-id', 'synthetic-password-hash'))
            c.execute('INSERT INTO messages VALUES(?,?,?,?)', (1, 'immutable-synthetic-id', 'Synthetic accepted answer', '[{"marker":"[KB1]"}]'))
        self.db.chmod(0o600)
    def tearDown(self): self.tmp.cleanup()
    def args(self, **extra):
        return argparse.Namespace(service_file=str(self.service), service='source', media=str(self.media),
            config=[str(self.config)], copilot_sqlite=str(self.db), output=str(self.root / 'backup'),
            writers_quiesced=True, **extra)
    def backup(self):
        baseline = {'User': {'rows': 1, 'serialized_bytes': 20, 'sha256': 'a' * 64}}
        def invoke(argv, env, **kwargs):
            self.assertNotIn('synthetic-not-real', str(argv))
            if kwargs.get('output') is not None: kwargs['output'].write(b'synthetic-pg-custom-dump')
        with patch.object(p, 'checked_authority'), patch.object(p, 'pg_manifest', return_value=baseline), \
             patch.object(p, 'client', side_effect=lambda x: x), patch.object(p, 'invoke', side_effect=invoke):
            result = p.backup(self.args())
        return result, baseline
    def test_backup_and_new_restore_keep_hashes_owners_messages_media_and_configuration(self):
        result, baseline = self.backup()
        self.assertTrue(result['backup_created']); self.assertFalse(result['restore_verified'])
        bundle = self.root / 'backup'; before = p.sqlite_manifest(self.db)
        args = argparse.Namespace(backup=str(bundle), service_file=str(self.service), service='target', output=str(self.root / 'restored'))
        with patch.object(p, 'checked_authority'), patch.object(p, 'query', return_value='0'), \
             patch.object(p, 'pg_manifest', return_value=baseline), patch.object(p, 'client', side_effect=lambda x: x), \
             patch.object(p, 'invoke') as command:
            out = p.restore_new(args)
        self.assertTrue(out['verified']); self.assertFalse(out['production_restore_verified'])
        self.assertEqual(before, p.sqlite_manifest(self.root / 'restored/copilot.db'))
        self.assertEqual((self.root / 'restored/media/synthetic.wav').read_bytes(), (self.media / 'synthetic.wav').read_bytes())
        self.assertEqual(self.config.read_text(), 'AUTH_SECRET=synthetic-not-real\n')
        self.assertNotIn('--clean', str(command.call_args)); self.assertNotIn('reset', str(command.call_args))
        self.assertEqual((bundle / 'website.pgdump').stat().st_mode & 0o777, 0o600)
        self.assertEqual(bundle.stat().st_mode & 0o777, 0o700)
    def test_nonempty_restore_target_is_refused_before_any_write(self):
        self.backup()
        args = argparse.Namespace(backup=str(self.root / 'backup'), service_file=str(self.service), service='target', output=str(self.root / 'restored'))
        with patch.object(p, 'checked_authority'), patch.object(p, 'query', return_value='1'), patch.object(p, 'invoke') as command:
            with self.assertRaisesRegex(p.Refused, 'restore_target_not_empty'): p.restore_new(args)
        command.assert_not_called(); self.assertFalse((self.root / 'restored').exists())
    def test_source_or_remote_restore_service_is_refused_before_database_commands(self):
        self.backup()
        args = argparse.Namespace(backup=str(self.root / 'backup'), service_file=str(self.service), service='source', output=str(self.root / 'restored'))
        with patch.object(p, 'invoke') as command:
            with self.assertRaisesRegex(p.Refused, 'new_loopback_rehearsal_target_required'): p.restore_new(args)
        command.assert_not_called()
    def test_media_drift_fails_and_preserves_partial_backup(self):
        real = p.tree_manifest
        calls = 0
        def drifting(path):
            nonlocal calls
            calls += 1
            value = real(path)
            if calls > 1: value['new-file'] = {'bytes': 0, 'sha256': 'b' * 64}
            return value
        with patch.object(p, 'tree_manifest', side_effect=drifting):
            with self.assertRaisesRegex(p.Refused, 'source_changed_during_backup'): self.backup()
        self.assertTrue((self.root / 'backup/website.pgdump').exists())
        self.assertFalse((self.root / 'backup/backup-manifest.json').exists())
    def test_no_write_quiescence_does_not_claim_a_backup(self):
        a = self.args(); a.writers_quiesced = False
        with self.assertRaisesRegex(p.Refused, 'explicit_writer_quiescence'): p.backup(a)
        self.assertFalse((self.root / 'backup').exists())
    def test_existing_output_and_release_output_are_refused(self):
        existing = self.root / 'existing'; existing.mkdir()
        for path in (existing, self.root / 'upload-ready/secret-backup'):
            with self.assertRaises(p.Refused): p.new_private_dir(path)
    def test_service_file_permissions_and_redirected_authority_are_refused(self):
        self.service.chmod(0o644)
        with self.assertRaisesRegex(p.Refused, 'protected_owner_only'): p.service(self.service, 'source')
        self.service.chmod(0o600); self.service.write_text('[source]\nhost=127.0.0.1\nhostaddr=8.8.8.8\nport=5432\ndbname=synthetic\nuser=test\n')
        with self.assertRaisesRegex(p.Refused, 'ambiguous_service_authority'): p.service(self.service, 'source')
    def test_ambient_production_destination_and_password_do_not_reach_clients(self):
        with patch.dict(os.environ, {'PGHOST': 'production.invalid', 'PGPASSWORD': 'not-for-this-operation', 'DATABASE_URL': 'not-for-this-operation'}):
            env = p.environment(self.service)
        self.assertNotIn('PGHOST', env); self.assertNotIn('PGPASSWORD', env); self.assertNotIn('DATABASE_URL', env)
        self.assertIn('default_transaction_read_only=on', env['PGOPTIONS'])
    def test_traversal_and_symlink_media_archives_are_refused(self):
        for name, kind in [('../escape', tarfile.REGTYPE), ('linked', tarfile.SYMTYPE)]:
            path = self.root / ('unsafe-' + str(kind) + '.tar')
            with tarfile.open(path, 'w') as h:
                item = tarfile.TarInfo(name); item.type = kind; item.linkname = '/private'; h.addfile(item)
            target = self.root / ('target-' + str(kind)); target.mkdir()
            with self.assertRaises(p.Refused): p.safe_extract(path, target, {name: {'bytes': 0, 'sha256': 'a' * 64}})


if __name__ == '__main__': unittest.main()
