"""Offline export integrity/secret boundaries; no build, DB or service effects."""
import importlib.util
import json
from pathlib import Path
import tempfile
import shutil
import tarfile
import unittest
from unittest.mock import patch
from types import SimpleNamespace

BASE = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('beta_release', BASE / 'release.py')
r = importlib.util.module_from_spec(spec); spec.loader.exec_module(r)


class ReleaseGuards(unittest.TestCase):
    def test_dangerous_demo_commands_are_removed_without_changing_dependencies(self):
        source = {'scripts': {'build': 'next build', 'db:seed': 'seed', 'db:reset': 'reset', 'infra:down': 'down'},
                  'dependencies': {'next': '16.3.0'}}
        result = json.loads(r.without_demo_scripts(json.dumps(source).encode()))
        self.assertEqual(result['dependencies'], source['dependencies'])
        self.assertEqual(result['scripts'], {'build': 'next build'})
    def test_seed_config_is_removed_but_migration_path_preserved(self):
        raw = b"migrations: {\n path: 'prisma/migrations',\n seed: 'tsx --conditions=react-server prisma/seed.ts',\n},\n"
        transformed = r.without_seed_config(raw)
        self.assertIn(b'prisma/migrations', transformed); self.assertNotIn(b'seed:', transformed)
        with self.assertRaises(ValueError): r.without_seed_config(b'changed unknown config')
    def test_credentials_and_private_conversations_are_rejected_from_evidence(self):
        for value in ({'password': 'x'}, {'checks': [{'messages': ['private']}]}, {'session_id': 'private'}):
            with self.assertRaises(ValueError): r.public_evidence(value)
        r.public_evidence({'tests_passed': 2549, 'checks': {'owner_isolation': 'PASS'}})
    def test_file_scan_refuses_secret_env_and_symlink_without_reading_secret_values(self):
        for case in ('env', 'link', 'cache'):
            with tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                if case == 'env': (root / '.env').write_text('AUTH_SECRET=synthetic')
                if case == 'link': (root / 'link').symlink_to('/private')
                if case == 'cache': (root / 'node_modules').mkdir()
                with self.assertRaises(ValueError): r.file_inventory(root)
    def test_release_identity_is_versioned_and_not_a_historical_package(self):
        self.assertTrue(r.RELEASE_NAME.fullmatch('rorodj-signed-in-beta-20261111-r1'))
        self.assertFalse(r.RELEASE_NAME.fullmatch('../overwrite'))
        self.assertFalse(r.RELEASE_NAME.fullmatch('rorodj-release-candidate-2026-10-29-r1'))
    def test_required_runtime_includes_content_clients_worker_and_native_control(self):
        for path in ['website/src/generated/prisma/client.js', 'website/public/lyric-dj/index.html',
                     'copilot-api/app/knowledge_base/source_registry.json',
                     'copilot-api/app/pronunciation_data/CMUDICT-LICENSE',
                     'inference/app/services/generation_control.py']:
            self.assertIn(path, r.REQUIRED)
    def test_templates_keep_explicit_disabled_defaults_and_no_invite_mode(self):
        web = (BASE / 'website.env.example').read_text(); api = (BASE / 'copilot-api.env.example').read_text()
        self.assertIn('RORO_DJ_COPILOT_ENABLED=false', web); self.assertIn('RORO_DJ_BETA_MODE=false', web)
        for setting in ['RORODJ_COPILOT_ENABLED=false', 'RORODJ_COPILOT_PUBLIC_SIGNED_IN=true',
                        'RORODJ_BETA_WEBSITE_AUTH_REQUIRED=false', 'RORODJ_DURABLE_ADMISSION_ENABLED=true',
                        'RORODJ_VOICE_ENABLED=false']:
            self.assertIn(setting, api)
        self.assertNotIn('tls_insecure_skip_verify\n', (BASE / 'inference-forward.Caddyfile').read_text())
    def test_complete_synthetic_export_source_binding_new_folder_and_tamper_detection(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp).resolve() / 'project'; project.mkdir(); (project / 'upload-ready').mkdir()
            shutil.copytree(BASE, project / 'deployment/signed-in-beta')
            web = project / 'main website'; web.mkdir()
            def put(rel, data='synthetic'):
                p = project / rel; p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text(data); return p
            put('main website/src/app/layout.tsx', 'export default function Layout() { return null }')
            put('main website/public/brand.txt'); put('main website/content/blog/article.md')
            schema = put('main website/prisma/schema.prisma', 'synthetic-schema')
            migration = put('main website/prisma/migrations/migration_lock.toml', 'synthetic-migration')
            seed_sources = [
                put('main website/prisma/seed.ts', "import './seed/catalogue'"),
                put('main website/prisma/seed/catalogue.ts', "import '../../scripts/demo-media/catalogue'"),
                put('main website/prisma/seed/nested/palette.ts', "import '../../../scripts/demo-media/palette'"),
            ]
            put('main website/integrations/dj-bot/src/App.tsx', 'export default function App(){return null}')
            put('main website/integrations/dj-bot/public/website-fonts.css')
            for name in ['Dockerfile', '.dockerignore', 'package-lock.json', 'next.config.ts', 'tsconfig.json']:
                put('main website/' + name)
            for name in ['package-lock.json', 'index.html', 'tsconfig.json']:
                put('main website/integrations/dj-bot/' + name)
            for name in ['main website/package.json', 'main website/integrations/dj-bot/package.json']:
                put(name, json.dumps({'version': '0.1.0', 'scripts': {'build': 'build', 'db:reset': 'reset'}}))
            put('main website/prisma.config.ts', "migrations: {\n path: 'prisma/migrations',\n seed: 'tsx --conditions=react-server prisma/seed.ts',\n},\n")
            put('main website/scripts/build-dj-integration.mjs')
            for name in ['Dockerfile', '.dockerignore', 'runtime-constraints.txt', 'alembic.ini', 'scripts/mlx_controlled_server.py',
                         'app/__init__.py', 'app/services/__init__.py', 'app/services/generation_control.py', 'app/main.py',
                         'app/knowledge_base/source_registry.json', 'app/pronunciation_data/CMUDICT-LICENSE', 'migrations/env.py']:
                put('backend/' + name)
            put('backend/pyproject.toml', '[project]\nversion="0.1.0"\n')
            candidate = project / 'candidate'; shutil.copytree(web, candidate)
            for name in ['src/generated/prisma/client.js', 'src/generated/prisma/query_compiler_fast_bg.wasm', 'public/lyric-dj/index.html']:
                p = candidate / name; p.parent.mkdir(parents=True, exist_ok=True); p.write_text('synthetic-generated')
            (candidate / '.next').mkdir(); (candidate / '.next/BUILD_ID').write_text('SYNTHETIC-UNIT-BUILD')
            args = SimpleNamespace(release_id='rorodj-signed-in-beta-20261111-r999', verified_website_root=str(candidate), evidence_dir=None)
            with patch.object(r, 'PROJECT', project):
                result = r.export(args); root = Path(result['release_folder'])
                self.assertTrue(r.verify(root, project)['verified'])
                self.assertFalse((root / 'website/prisma/seed.ts').exists())
                self.assertFalse((root / 'website/prisma/seed').exists())
                self.assertEqual((root / 'website/prisma/schema.prisma').read_bytes(), schema.read_bytes())
                self.assertEqual((root / 'website/prisma/migrations/migration_lock.toml').read_bytes(), migration.read_bytes())
                self.assertTrue(all(p.is_file() for p in seed_sources))
                self.assertFalse(any(row['path'].startswith('website/prisma/seed')
                                     for row in json.loads((root / 'evidence/export-inventory.json').read_text())['files']))
                # Fail closed even before checksums if a seed entry or any part
                # of its dependency tree is introduced into a release later.
                for forbidden in ['website/prisma/seed.ts', 'website/prisma/seed/nested/demo.ts']:
                    injected = root / forbidden; injected.parent.mkdir(parents=True, exist_ok=True)
                    injected.write_text('development-only import')
                    with self.assertRaisesRegex(ValueError, 'legacy_entrypoint_or_second_login_exported'):
                        r.verify(root, project)
                    injected.unlink()
                    if forbidden.startswith('website/prisma/seed/'):
                        shutil.rmtree(root / 'website/prisma/seed')
                archived = r.archive(root)
                self.assertTrue(archived['archive_tree_parity']['verified'])
                unsafe = project / 'unsafe.tar'
                with tarfile.open(unsafe, 'w') as h:
                    h.addfile(tarfile.TarInfo(root.name + '/../escape'))
                with self.assertRaisesRegex(ValueError, 'unsafe_archive_member'):
                    r.check_archive(unsafe, root)
                with self.assertRaisesRegex(ValueError, 'new_release_folder_required'): r.export(args)
                # Even a freshly regenerated checksum cannot bless a changed
                # application file or a file without source provenance.
                (root / 'website/src/extra.ts').write_text('unexpected runtime code')
                with self.assertRaisesRegex(ValueError, 'unlisted_application_file_refused'): r.finalize(root)


if __name__ == '__main__': unittest.main()
