"""Validate future local Compose bindings without starting or inspecting services."""
import json
from pathlib import Path
import shutil
import subprocess

import pytest

ROOT = Path(__file__).resolve().parents[2]


@pytest.mark.skipif(shutil.which('docker') is None, reason='Docker Compose CLI is not installed.')
@pytest.mark.parametrize('relative', ['docker-compose.yml', 'main website/docker-compose.yml', 'main website/compose.local.yml'])
def test_development_ports_are_explicit_loopback_and_do_not_read_env_files(relative):
    result = subprocess.run(['docker', 'compose', '-f', str(ROOT / relative), 'config',
        '--no-interpolate', '--no-env-resolution', '--format=json'], capture_output=True, text=True, timeout=15)
    if result.returncode and 'is not a docker command' in result.stderr:
        pytest.skip('Docker Compose plugin is not installed.')
    assert result.returncode == 0, 'Local Compose configuration must validate without environment resolution.'
    config = json.loads(result.stdout)
    ports = [port for service in config['services'].values() for port in service.get('ports', [])]
    assert ports and all(port.get('host_ip') == '127.0.0.1' for port in ports)
    if relative == 'main website/compose.local.yml':
        assert {str(port['published']) for port in ports} == {'55434', '56380'}
