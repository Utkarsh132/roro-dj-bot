"""Install pinned public speech assets in a dedicated NEW local runtime.

Gemma's environment and all service/power/trust settings stay untouched. An
interrupted asset download is never published as a usable model. The installer
can recover its own stale .part file, refuses symlinked internal paths and
serializes repeated setup attempts. Inference performs no installation/download.
"""
from __future__ import annotations

import argparse
from contextlib import contextmanager
import fcntl
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import platform
import re
import stat
import subprocess
import sys
from urllib.parse import urlsplit
from urllib.request import urlopen
import venv

BACKEND = Path(__file__).resolve().parents[1]
MARKER = 'RORO isolated speech output runtime v1\n'
BLOCK = 1024 * 1024


def _safe_directory(path: Path, *, create=False):
    if path.is_symlink():
        raise RuntimeError('A dedicated speech directory must not be a symlink')
    if create:
        path.mkdir(mode=0o700, exist_ok=True)
    info = path.lstat()
    if (not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o022):
        raise RuntimeError('A private owned speech directory is required')


def _safe_file(path: Path):
    info = path.lstat()
    if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o022):
        raise RuntimeError('An owned regular speech asset is required')
    return info


def _digest(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        while data := stream.read(BLOCK):
            digest.update(data)
    return digest.hexdigest()


def _verified(path: Path, item: dict) -> bool:
    return _safe_file(path).st_size == item['bytes'] and _digest(path) == item['sha256']


def _asset_target(assets: Path, name: str) -> Path:
    if not isinstance(name, str) or not re.fullmatch(r'[A-Za-z0-9_./-]{1,160}', name):
        raise RuntimeError('Invalid pinned speech asset path')
    relative = PurePosixPath(name)
    if (not relative.parts or '\\' in name or relative.is_absolute() or name != str(relative)
            or any(part in {'.', '..', ''} for part in relative.parts)):
        raise RuntimeError('Invalid pinned speech asset path')
    parent = assets
    for part in relative.parts[:-1]:
        parent = parent / part
        _safe_directory(parent, create=True)
    return parent / relative.name


def _validate_manifest(manifest):
    if (not isinstance(manifest, dict) or manifest.get('model') != 'hexgrad/Kokoro-82M'
            or not re.fullmatch(r'[a-f0-9]{40}', manifest.get('model_revision', ''))
            or not isinstance(manifest.get('assets'), dict) or not manifest['assets']):
        raise RuntimeError('Invalid pinned speech manifest')
    for name, item in manifest['assets'].items():
        if not isinstance(name, str) or not re.fullmatch(r'[A-Za-z0-9_./-]{1,160}', name):
            raise RuntimeError('Invalid pinned speech asset path')
        relative = PurePosixPath(name)
        if (not relative.parts or '\\' in name or relative.is_absolute() or name != str(relative)
                or any(part in {'.', '..', ''} for part in relative.parts)):
            raise RuntimeError('Invalid pinned speech asset path')
        if (not isinstance(item, dict) or type(item.get('bytes')) is not int or not 0 < item['bytes'] <= 512 * 1024 * 1024
                or not re.fullmatch(r'[a-f0-9]{64}', item.get('sha256', ''))):
            raise RuntimeError('Invalid public speech asset pin')
        url = urlsplit(item.get('url', ''))
        if (url.scheme != 'https' or url.hostname not in {'huggingface.co', 'raw.githubusercontent.com'}
                or url.username or url.password or url.fragment):
            raise RuntimeError('Pinned speech assets require a trusted HTTPS origin')


def download_asset(assets: Path, name: str, item: dict):
    """Hash/size verify before atomic publication; no symlink is followed."""
    _safe_directory(assets)
    target = _asset_target(assets, name)
    partial = target.with_name(target.name + '.part')
    # lexists-style check: dangling symlinks must also be refused.
    if partial.exists() or partial.is_symlink():
        _safe_file(partial)
    if target.exists() or target.is_symlink():
        if not _verified(target, item):
            raise RuntimeError('Existing speech asset differs from its pin; preserve it and choose a new runtime')
        return
    if partial.exists():
        if _verified(partial, item):
            os.replace(partial, target)
            return
        # Only the installer's own known, regular .part file is recoverable.
        partial.unlink()
    fd = os.open(partial, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, 'O_NOFOLLOW', 0), 0o600)
    created = os.fstat(fd)
    try:
        digest, length = hashlib.sha256(), 0
        with os.fdopen(fd, 'wb') as stream:
            with urlopen(item['url'], timeout=90) as response:
                while data := response.read(BLOCK):
                    length += len(data)
                    if length > item['bytes']:
                        raise RuntimeError('Public speech asset size differs from pin')
                    digest.update(data)
                    stream.write(data)
            if length != item['bytes'] or digest.hexdigest() != item['sha256']:
                raise RuntimeError('Public speech asset hash or size differs from pin')
            stream.flush()
            os.fsync(stream.fileno())
        # A concurrent local replacement is not an excuse to overwrite it.
        if target.exists() or target.is_symlink():
            raise RuntimeError('Speech asset appeared during download')
        actual = partial.lstat()
        if not stat.S_ISREG(actual.st_mode) or (actual.st_dev, actual.st_ino) != (created.st_dev, created.st_ino):
            raise RuntimeError('Speech partial asset changed during download')
        os.replace(partial, target)
    except BaseException:
        try:
            info = partial.lstat()
            if stat.S_ISREG(info.st_mode) and (info.st_dev, info.st_ino) == (created.st_dev, created.st_ino):
                partial.unlink()
        except FileNotFoundError:
            pass
        raise


@contextmanager
def _installation_lock(directory: Path):
    path = directory / '.setup.lock'
    if path.exists() or path.is_symlink():
        _safe_file(path)
    fd = os.open(path, os.O_RDWR | os.O_CREAT | getattr(os, 'O_NOFOLLOW', 0), 0o600)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError('Speech setup is already running for this directory') from None
        yield
    finally:
        os.close(fd)  # Kernel releases the lock after a crash or interruption.


def _write_json(path: Path, value):
    if path.exists() or path.is_symlink():
        _safe_file(path)
    partial = path.with_name(path.name + '.part')
    if partial.exists() or partial.is_symlink():
        _safe_file(partial)
        partial.unlink()
    fd = os.open(partial, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, 'O_NOFOLLOW', 0), 0o600)
    with os.fdopen(fd, 'w') as stream:
        json.dump(value, stream, indent=2)
        stream.write('\n')
        stream.flush(); os.fsync(stream.fileno())
    os.replace(partial, path)


def _pip(interpreter: Path, *arguments: str, capture_output=False):
    # Ignore caller Python paths, PIP_TARGET/PIP_PREFIX, extra indexes and user
    # config that could otherwise redirect installation into the Gemma env.
    env = {key: os.environ[key] for key in ('PATH', 'HOME', 'TMPDIR', 'SYSTEMROOT') if key in os.environ}
    env.update(PIP_CONFIG_FILE=os.devnull, PIP_DISABLE_PIP_VERSION_CHECK='1')
    return subprocess.run([str(interpreter), '-I', '-m', 'pip', *arguments],
                          env=env, check=True, capture_output=capture_output, text=True)


def setup(directory: Path):
    directory = directory.expanduser().absolute()
    if directory.is_symlink():
        raise SystemExit('Choose a new directory dedicated to speech output; symlinks are not allowed.')
    marker = directory / 'RORO-SPEECH-RUNTIME'
    if directory.exists():
        _safe_directory(directory)
        if not marker.exists() or marker.is_symlink():
            raise SystemExit('Choose a new directory dedicated to speech output.')
        _safe_file(marker)
        if marker.read_text() != MARKER:
            raise SystemExit('Existing directory is not this dedicated speech runtime.')
    else:
        directory.mkdir(mode=0o700, parents=True)
        with marker.open('x') as stream:
            stream.write(MARKER)
    manifest = json.loads((BACKEND / 'speech-assets.json').read_text())
    _validate_manifest(manifest)
    with _installation_lock(directory):
        environment = directory / 'tts-env'
        if environment.exists() or environment.is_symlink():
            _safe_directory(environment)
            cfg = environment / 'pyvenv.cfg'
            if not cfg.exists() or cfg.is_symlink():
                raise RuntimeError('Speech environment is incomplete; choose a new dedicated runtime')
            _safe_file(cfg)
            if not re.search(r'(?im)^include-system-site-packages\s*=\s*false\s*$', cfg.read_text()):
                raise RuntimeError('Speech environment must not share working-model site packages')
        else:
            venv.EnvBuilder(with_pip=True, system_site_packages=False).create(environment)
        _safe_directory(environment / 'bin')
        interpreter = environment / 'bin/python'
        if not interpreter.is_file():
            raise RuntimeError('Speech environment has no Python interpreter')
        assets = directory / 'assets'
        _safe_directory(assets, create=True)
        # Refuse internal symlinks before invoking pip or downloading anything.
        for name in manifest['assets']:
            target = _asset_target(assets, name)
            for path in (target, target.with_name(target.name + '.part')):
                if path.exists() or path.is_symlink():
                    _safe_file(path)
        requirements = BACKEND / 'requirements-speech-local.lock.txt'
        _pip(interpreter, 'install', '--index-url', 'https://pypi.org/simple', '-r', str(requirements))
        for name, item in manifest['assets'].items():
            download_asset(assets, name, item)
        _write_json(assets / 'manifest.json', manifest)
        versions = _pip(interpreter, 'list', '--format=json', capture_output=True)
        _write_json(directory / 'setup-receipt.json', {
            'schema': 'roro.speech-runtime.v1', 'python': platform.python_version(),
            'platform': platform.system() + '-' + platform.machine(),
            'requirements_sha256': _digest(requirements),
            'model_manifest_sha256': _digest(assets / 'manifest.json'),
            'installed_packages': json.loads(versions.stdout), 'existing_working_runtime_modified': False,
        })
    print('Isolated speech runtime ready. Configure only the intended API process with:')
    print('RORODJ_SPEECH_ENABLED=true')
    print('RORODJ_SPEECH_PYTHON='+str(interpreter))
    print('RORODJ_SPEECH_ASSETS_PATH='+str(assets))
    print('RORODJ_SPEECH_WORKER_PATH='+str(BACKEND/'scripts/speech_worker.py'))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(); parser.add_argument('--directory', type=Path, required=True)
    setup(parser.parse_args().directory)
