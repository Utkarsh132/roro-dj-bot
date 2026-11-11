#!/usr/bin/env python3
"""Local source export and read-only release verification. Never deploys.

Extends the existing release-inventory approach with an embedded-only website
client and source/artifact parity. No network, database or build is performed.
Existing folders/archives are never replaced. No environment file is loaded.
"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import tarfile
import tomllib

HERE = Path(__file__).resolve().parent
PROJECT = HERE.parents[1] if HERE.name == 'signed-in-beta' else None
RELEASE_NAME = re.compile(r'rorodj-signed-in-beta-\d{8}-r[1-9]\d*')
SKIP_DIRS = {'.git', 'node_modules', '.next', '__pycache__', '.pytest_cache', '.ruff_cache',
             '.storage', '.mail', '.local', '.refactor-backups', 'backups', 'training', 'evaluation',
             'tests', 'e2e', 'test-results', 'playwright-report', 'coverage', 'dist'}
PRIVATE_SUFFIXES = re.compile(r'\.(?:db(?:-[\w]+)?|sqlite[\w.-]*|dump|pgdump|log|pyc|pyo|safetensors|gguf|pt|pth|ckpt|key|pem|p12|pfx|tsbuildinfo|dylib|node)$', re.I)
SECRET_PATTERNS = [re.compile(rb'-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----'),
    re.compile(rb'\b(?:AKIA|ASIA)[A-Z0-9]{16}\b'), re.compile(rb'\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b'),
    re.compile(rb'\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b'),
    re.compile(rb'\bsk-(?:proj-|svcacct-)[A-Za-z0-9_-]{32,}\b')]
EVIDENCE_PRIVATE_KEYS = {'password', 'passwords', 'token', 'access_token', 'refresh_token', 'cookie', 'cookies',
    'secret', 'auth_secret', 'headers', 'body', 'messages', 'prompt', 'reply', 'transcript', 'conversation_text',
    'session_id', 'owner_id', 'user_id', 'email', 'username', 'handle', 'generation_id', 'request_id'}
REQUIRED = ['README.md', 'DEPLOYMENT.md', 'DATA-PRESERVATION.md', 'INFERENCE.md', 'EMERGENCY-DISABLE.md',
    'KNOWN-LIMITATIONS.md', 'website/Dockerfile', 'website/package-lock.json', 'website/prisma/schema.prisma',
    'website/src/generated/prisma/client.js', 'website/src/generated/prisma/query_compiler_fast_bg.wasm',
    'website/public/lyric-dj/index.html', 'website/integrations/dj-bot/package-lock.json',
    'website/scripts/build-dj-integration.mjs', 'copilot-api/Dockerfile', 'copilot-api/runtime-constraints.txt',
    'copilot-api/app/main.py', 'copilot-api/app/knowledge_base/source_registry.json',
    'copilot-api/app/pronunciation_data/CMUDICT-LICENSE', 'inference/scripts/mlx_controlled_server.py',
    'inference/app/services/generation_control.py', 'deployment/website.override.example.yml',
    'deployment/copilot-api.compose.example.yml', 'ops/preserve.py', 'verification/verify_release.py']


def need(value, category):
    if not value:
        raise ValueError(category)


def digest(path):
    h = hashlib.sha256()
    with Path(path).open('rb') as f:
        for block in iter(lambda: f.read(1024 * 1024), b''):
            h.update(block)
    return h.hexdigest()


def regular(path):
    p = Path(path)
    need(p.is_file() and not p.is_symlink() and p.resolve() == p.absolute(), 'regular_source_file_required')
    return p


def relative(value):
    p = Path(value)
    return bool(value and not p.is_absolute() and '..' not in p.parts and '\\' not in value)


def runtime_file(path):
    return (not any(p in SKIP_DIRS or p.startswith('.venv') for p in path.parts)
            and not path.name.startswith('.env') and path.name != '.DS_Store'
            and not PRIVATE_SUFFIXES.search(path.name)
            and '.test.' not in path.name and '.spec.' not in path.name)


def files(root):
    for base, dirs, names in os.walk(root, followlinks=False):
        for name in dirs + names:
            need(not (Path(base) / name).is_symlink(), 'source_symlink_refused')
        dirs[:] = sorted(d for d in dirs if d not in SKIP_DIRS and not d.startswith('.venv'))
        for name in sorted(names):
            p = Path(base) / name
            if runtime_file(p.relative_to(root)):
                yield regular(p)


def public_evidence(value):
    if isinstance(value, dict):
        need(not (set(value) & EVIDENCE_PRIVATE_KEYS), 'private_evidence_field_refused')
        for v in value.values(): public_evidence(v)
    elif isinstance(value, list):
        for v in value: public_evidence(v)


def copy_file(source, destination, rows, source_label, transform=None):
    source = regular(source)
    destination.parent.mkdir(parents=True, exist_ok=True)
    data = source.read_bytes()
    if transform:
        data = transform(data)
    with destination.open('xb') as f: f.write(data)
    rows.append({'path': str(destination.relative_to(rows.root)), 'source': source_label,
                 'source_sha256': digest(source), 'export_sha256': digest(destination),
                 'transformed': bool(transform)})


class Inventory(list):
    def __init__(self, root):
        super().__init__(); self.root = root


def without_demo_scripts(raw):
    value = json.loads(raw)
    for name in list(value.get('scripts', {})):
        if name in ('db:seed', 'db:reset', 'db:migrate', 'infra:up', 'infra:down', 'verify', 'test') or name.startswith('test:'):
            value['scripts'].pop(name, None)
    return (json.dumps(value, indent=2) + '\n').encode()


def without_seed_config(raw):
    text = raw.decode()
    text, n = re.subn(r'^\s*seed:\s*[\'\"]tsx --conditions=react-server prisma/seed\.ts[\'\"],?\s*\n', '', text, flags=re.M)
    need(n == 1, 'expected_prisma_seed_definition_not_found')
    return text.encode()


def export(args):
    need(PROJECT is not None and RELEASE_NAME.fullmatch(args.release_id), 'source_export_release_id_required')
    root = PROJECT / 'upload-ready' / args.release_id
    need(not root.exists() and not root.is_symlink(), 'new_release_folder_required')
    web = Path(args.verified_website_root).expanduser().absolute()
    need(web.is_dir() and not web.is_symlink(), 'verified_website_root_required')
    # A build must have used exactly the maintained runtime sources exported.
    for name in ('src', 'integrations/dj-bot/src'):
        for source in files(PROJECT / 'main website' / name):
            rel = source.relative_to(PROJECT / 'main website')
            if str(rel).startswith('src/generated/'): continue
            need(digest(regular(web / rel)) == digest(source), 'verified_website_source_parity_failed')
    need((web / '.next/BUILD_ID').is_file(), 'verified_website_build_id_missing')
    root.mkdir(); rows = Inventory(root)

    def one(rel, dest=None, transform=None):
        copy_file(PROJECT / rel, root / (dest or rel), rows, rel, transform)

    def tree(src, dst, *, origin=None):
        original = origin or PROJECT / src
        for source in files(original):
            rel = source.relative_to(original)
            if src == 'main website/src' and str(rel).startswith('generated/'): continue
            if src == 'main website/public' and str(rel).startswith('lyric-dj/'): continue
            # The demo seed imports development-only catalogue helpers. Exclude
            # its complete source closure so Next's production type check does
            # not follow these imports; schema and migrations remain intact.
            if src == 'main website/prisma' and (rel == Path('seed.ts') or rel.parts[0] == 'seed'): continue
            label = str(Path(src) / rel) if origin is None else '@verified-website/' + str(Path(src) / rel)
            copy_file(source, root / dst / rel, rows, label)

    for src, dst in [('main website/src', 'website/src'), ('main website/public', 'website/public'),
        ('main website/content', 'website/content'), ('main website/prisma', 'website/prisma'),
        ('main website/integrations/dj-bot/src', 'website/integrations/dj-bot/src'),
        ('main website/integrations/dj-bot/public', 'website/integrations/dj-bot/public'),
        ('backend/app', 'copilot-api/app'), ('backend/migrations', 'copilot-api/migrations')]: tree(src, dst)
    tree('src/generated/prisma', 'website/src/generated/prisma', origin=web / 'src/generated/prisma')
    tree('public/lyric-dj', 'website/public/lyric-dj', origin=web / 'public/lyric-dj')
    for name in ['Dockerfile', '.dockerignore', 'package-lock.json', 'next.config.ts', 'tsconfig.json',
                 'next-env.d.ts', 'postcss.config.mjs', 'eslint.config.mjs']:
        if (PROJECT / 'main website' / name).is_file(): one('main website/' + name, 'website/' + name)
    one('main website/package.json', 'website/package.json', without_demo_scripts)
    one('main website/prisma.config.ts', 'website/prisma.config.ts', without_seed_config)
    for name in ['package-lock.json', 'index.html', 'tsconfig.json']:
        one('main website/integrations/dj-bot/' + name, 'website/integrations/dj-bot/' + name)
    one('main website/integrations/dj-bot/package.json', 'website/integrations/dj-bot/package.json', without_demo_scripts)
    for name in ['build-dj-integration.mjs']:
        one('main website/scripts/' + name, 'website/scripts/' + name)
    for name in ['Dockerfile', '.dockerignore', 'pyproject.toml', 'runtime-constraints.txt', 'alembic.ini']:
        one('backend/' + name, 'copilot-api/' + name)
    for name in ['scripts/mlx_controlled_server.py', 'app/__init__.py', 'app/services/__init__.py', 'app/services/generation_control.py']:
        one('backend/' + name, 'inference/' + name)
    for name in ['README.md', 'DEPLOYMENT.md', 'DATA-PRESERVATION.md', 'INFERENCE.md', 'EMERGENCY-DISABLE.md', 'KNOWN-LIMITATIONS.md']:
        one('deployment/signed-in-beta/' + name, name)
    for source in HERE.iterdir():
        if source.name.endswith(('.example', '.example.yml', '.fragment')) or 'Caddyfile' in source.name:
            one('deployment/signed-in-beta/' + source.name, 'deployment/' + source.name)
    one('deployment/signed-in-beta/website.env.example', 'website/.env.example')
    one('deployment/signed-in-beta/website.env.example', 'website/.env.production.example')
    one('deployment/signed-in-beta/copilot-api.env.example', 'copilot-api/.env.example')
    one('deployment/signed-in-beta/ops/preserve.py', 'ops/preserve.py')
    one('deployment/signed-in-beta/release.py', 'verification/verify_release.py')
    if args.evidence_dir:
        evidence = Path(args.evidence_dir).expanduser().absolute()
        for source in sorted(evidence.glob('*.json')):
            value = json.loads(regular(source).read_text()); public_evidence(value)
            copy_file(source, root / 'evidence' / source.name, rows, '@sanitized-evidence/' + source.name)
    (root / 'evidence').mkdir(exist_ok=True)
    export_meta = {'schema': 'roro.signed-in-beta-export.v1', 'release_id': args.release_id,
        'at_utc': datetime.now(timezone.utc).isoformat(), 'status': 'LOCALLY_PREPARED_EXTERNAL_GATES_PENDING',
        'website_build_id': (web / '.next/BUILD_ID').read_text().strip(), 'files': list(rows),
        'production_verified': False, 'externally_available': False, 'model_settings_changed': False,
        'transformations': ['Remove demo/reset/infrastructure and development-test entrypoints from exported package.json files only; development test evidence is retained separately.',
                            'Remove demo-seed entry from exported prisma.config.ts and exclude prisma/seed.ts plus the complete prisma/seed source tree.'],
        'generated_content': 'Fresh verified website client assets/Prisma JS+WASM; target Linux image regenerates Prisma and Next output.',
        'excluded': ['Credentials/local env', 'Databases/private conversations/uploads', 'Model weights/adapters/training',
                     'Mac .next/node_modules/virtualenvs', 'Standalone client login', 'Legacy destructive deployment entrypoints']}
    (root / 'evidence/export-inventory.json').write_text(json.dumps(export_meta, indent=2) + '\n')
    package = json.loads((root / 'website/package.json').read_text())
    api_package = tomllib.loads((root / 'copilot-api/pyproject.toml').read_text())
    dependencies = {'schema': 'roro.release-runtime-requirements.v1', 'release_id': args.release_id,
        'website_application_version': package['version'], 'worker_application_version': package['version'],
        'app_worker_requirement': 'Use the same immutable website image for both.',
        'website_base_image_tag': 'node:24-slim', 'api_base_image_tag': 'python:3.12-slim',
        'api_application_version': api_package['project']['version'],
        'website_lock_sha256': digest(root / 'website/package-lock.json'),
        'embedded_client_lock_sha256': digest(root / 'website/integrations/dj-bot/package-lock.json'),
        'api_constraints_sha256': digest(root / 'copilot-api/runtime-constraints.txt'),
        'inference_runtime_inspected': {'python': '3.12.14', 'mlx': '0.32.3', 'mlx-lm': '0.32.0'},
        'model_revision': '549bd405037d98ba91de026f851569932fd73d3b',
        'target_platform_and_built_image_digests': 'Operator must verify and record before deployment.',
        'externally_available': False, 'production_verified': False}
    (root / 'DEPENDENCIES.json').write_text(json.dumps(dependencies, indent=2) + '\n')
    finalize(root)
    return {'exported': True, 'release_folder': str(root), 'files': len(rows), 'uploaded': False,
            'production_verified': False}


def file_inventory(root):
    out = {}
    for base, dirs, names in os.walk(root, followlinks=False):
        for name in dirs + names:
            p = Path(base) / name
            need(not p.is_symlink(), 'release_symlink_refused')
            need(name not in SKIP_DIRS and not name.startswith('.venv'), 'private_or_build_directory_refused')
        for name in names:
            p = Path(base) / name; rel = str(p.relative_to(root))
            need(p.is_file() and not PRIVATE_SUFFIXES.search(name) and name != '.DS_Store', 'private_or_special_file_refused')
            need(not name.startswith('.env') or name.endswith('.example'), 'local_environment_file_refused')
            need(p.stat().st_size <= 128 * 1024 * 1024, 'release_file_size_limit')
            raw = p.read_bytes()
            need(not any(x.search(raw) for x in SECRET_PATTERNS), 'credential_material_refused')
            if rel.startswith('evidence/'):
                need(p.suffix == '.json', 'only_sanitized_json_evidence_may_ship')
                public_evidence(json.loads(raw))
            if rel not in {'MANIFEST.json', 'SHA256SUMS'}: out[rel] = {'bytes': len(raw), 'sha256': hashlib.sha256(raw).hexdigest()}
    return dict(sorted(out.items()))


def verify(root, source=None):
    root = Path(root).absolute(); need(root.is_dir() and not root.is_symlink(), 'release_directory_required')
    need(not (root / 'website/scripts/ops').exists() and not (root / 'website/prisma/seed.ts').exists()
         and not (root / 'website/prisma/seed').exists() and not (root / 'copilot-client').exists(),
         'legacy_entrypoint_or_second_login_exported')
    need(all((root / rel).is_file() for rel in REQUIRED) and (root / 'DEPENDENCIES.json').is_file(), 'required_runtime_path_missing')
    inv = file_inventory(root); manifest = json.loads((root / 'MANIFEST.json').read_text())
    need(manifest['files'] == inv and manifest.get('production_verified') is False, 'release_manifest_mismatch')
    export_meta = json.loads((root / 'evidence/export-inventory.json').read_text())
    listed = {row['path'] for row in export_meta['files']}
    need(all(not rel.startswith(('website/', 'copilot-api/', 'inference/')) or rel in listed for rel in inv),
         'unlisted_application_file_refused')
    for row in export_meta['files']:
        need(relative(row['path']) and inv.get(row['path'], {}).get('sha256') == row['export_sha256'], 'export_inventory_mismatch')
        if source and not row['source'].startswith('@'):
            need(relative(row['source']) and digest(regular(Path(source) / row['source'])) == row['source_sha256'], 'maintained_source_changed_since_export')
    for rel, field in [('website/.env.example', 'RORO_DJ_COPILOT_ENABLED'), ('copilot-api/.env.example', 'RORODJ_COPILOT_ENABLED')]:
        need(re.search('^' + field + r'=false$', (root / rel).read_text(), re.M), 'copilot_default_must_be_disabled')
    expected = ''.join(v['sha256'] + '  ' + k + '\n' for k, v in inv.items())
    expected += digest(root / 'MANIFEST.json') + '  MANIFEST.json\n'
    need((root / 'SHA256SUMS').read_text() == expected, 'checksum_list_mismatch')
    return {'verified': True, 'files': len(inv), 'bytes': sum(v['bytes'] for v in inv.values()),
            'source_parity_checked': bool(source), 'production_verified': False, 'externally_available': False}


def finalize(root):
    root = Path(root).absolute()
    need(RELEASE_NAME.fullmatch(root.name) and root.parent.name == 'upload-ready', 'versioned_release_directory_required')
    inv = file_inventory(root)
    manifest = {'schema': 'roro.signed-in-beta-manifest.v1', 'release_id': root.name,
        'at_utc': datetime.now(timezone.utc).isoformat(), 'production_verified': False,
        'external_https_and_inference_verified': False, 'files': inv}
    (root / 'MANIFEST.json').write_text(json.dumps(manifest, indent=2) + '\n')
    sums = ''.join(v['sha256'] + '  ' + k + '\n' for k, v in inv.items())
    (root / 'SHA256SUMS').write_text(sums + digest(root / 'MANIFEST.json') + '  MANIFEST.json\n')
    return verify(root)


def archive(root):
    root = Path(root).absolute(); verify(root)
    out = root.with_name(root.name + '-PREPARED.tar.gz')
    need(not out.exists() and not out.is_symlink(), 'new_archive_required')
    with tarfile.open(out, 'x:gz') as handle:
        handle.add(root, arcname=root.name, recursive=True)
    parity = check_archive(out, root)
    checksum = digest(out)
    with Path(str(out) + '.sha256').open('x') as f: f.write(checksum + '  ' + out.name + '\n')
    return {'archive': str(out), 'sha256': checksum, 'archive_tree_parity': parity, 'uploaded': False}


def check_archive(archive_path, root):
    """Read/hash every member without extraction; links and traversal fail."""
    expected = file_inventory(root)
    for name in ['MANIFEST.json', 'SHA256SUMS']:
        expected[name] = {'bytes': (root / name).stat().st_size, 'sha256': digest(root / name)}
    observed = {}
    with tarfile.open(archive_path, 'r:*') as handle:
        for member in handle:
            if member.isdir():
                need(member.name == root.name or member.name.startswith(root.name + '/')
                     and relative(member.name), 'unsafe_archive_directory')
                continue
            need(member.isfile() and member.name.startswith(root.name + '/') and relative(member.name), 'unsafe_archive_member')
            name = member.name[len(root.name) + 1:]
            need(name not in observed and name in expected, 'unlisted_or_duplicate_archive_member')
            h, size = hashlib.sha256(), 0
            with handle.extractfile(member) as stream:
                for chunk in iter(lambda: stream.read(1024 * 1024), b''):
                    h.update(chunk); size += len(chunk)
            observed[name] = {'bytes': size, 'sha256': h.hexdigest()}
    need(observed == expected, 'archive_tree_parity_mismatch')
    return {'verified': True, 'member_files': len(observed)}


def main():
    p = argparse.ArgumentParser(description=__doc__); sub = p.add_subparsers(dest='action', required=True)
    e = sub.add_parser('export'); e.add_argument('--release-id', required=True)
    e.add_argument('--verified-website-root', required=True); e.add_argument('--evidence-dir')
    for name in ['verify', 'finalize', 'archive']:
        a = sub.add_parser(name); a.add_argument('--package-root', required=True)
        if name == 'verify': a.add_argument('--source-root')
    a = p.parse_args()
    try:
        result = export(a) if a.action == 'export' else verify(a.package_root, a.source_root) if a.action == 'verify' else finalize(a.package_root) if a.action == 'finalize' else archive(a.package_root)
        print(json.dumps(result, sort_keys=True))
    except (OSError, ValueError, KeyError, tarfile.TarError) as error:
        print(json.dumps({'verified': False, 'category': str(error) if isinstance(error, ValueError) else type(error).__name__,
                          'partial_export_retained': True})); raise SystemExit(1)


if __name__ == '__main__': main()
