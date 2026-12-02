"""Setup failure recovery without downloads, installations, workers or services."""
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
from types import SimpleNamespace

import pytest

SPEC = importlib.util.spec_from_file_location('speech_setup_under_test', Path(__file__).resolve().parents[1] / 'scripts/setup_speech.py')
speech_setup = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(speech_setup)

PAYLOAD = b'pinned-public-speech-asset'


def item(payload=PAYLOAD):
    return {'url': 'https://huggingface.co/hexgrad/Kokoro-82M/resolve/' + 'a'*40 + '/config.json',
            'bytes': len(payload), 'sha256': hashlib.sha256(payload).hexdigest()}


@pytest.fixture
def assets(tmp_path):
    path = tmp_path / 'assets'; path.mkdir(mode=0o700)
    return path


def download(monkeypatch, payload=PAYLOAD):
    called = []
    def open_url(url, timeout):
        called.append((url, timeout));return io.BytesIO(payload)
    monkeypatch.setattr(speech_setup, 'urlopen', open_url)
    return called


def test_verified_asset_is_atomically_published_without_partial(assets, monkeypatch):
    called = download(monkeypatch)
    speech_setup.download_asset(assets, 'voices/test.pt', item())
    assert (assets/'voices/test.pt').read_bytes() == PAYLOAD
    assert not (assets/'voices/test.pt.part').exists() and len(called) == 1


@pytest.mark.parametrize('payload', [PAYLOAD[:-1], PAYLOAD+b'extra', b'x'*len(PAYLOAD)])
def test_short_long_or_wrong_hash_never_publishes_asset(assets, monkeypatch, payload):
    download(monkeypatch, payload)
    with pytest.raises(RuntimeError):speech_setup.download_asset(assets, 'config.json', item())
    assert not (assets/'config.json').exists() and not (assets/'config.json.part').exists()


def test_interrupted_stream_cleans_only_own_partial_and_retry_succeeds(assets, monkeypatch):
    class Interrupted(io.BytesIO):
        calls = 0
        def read(self, n):
            self.calls += 1
            if self.calls == 1:return PAYLOAD[:4]
            raise OSError('simulated disconnect')
    monkeypatch.setattr(speech_setup, 'urlopen', lambda *_a,**_kw:Interrupted())
    with pytest.raises(OSError):speech_setup.download_asset(assets, 'config.json', item())
    assert not (assets/'config.json').exists() and not (assets/'config.json.part').exists()
    download(monkeypatch)
    speech_setup.download_asset(assets, 'config.json', item())
    assert (assets/'config.json').read_bytes() == PAYLOAD


def test_stale_partial_recovers_without_touching_unrelated_files(assets, monkeypatch):
    (assets/'config.json.part').write_bytes(b'incomplete')
    (assets/'preserve.txt').write_text('preserve')
    download(monkeypatch)
    speech_setup.download_asset(assets,'config.json',item())
    assert (assets/'config.json').read_bytes()==PAYLOAD and (assets/'preserve.txt').read_text()=='preserve'


def test_complete_verified_partial_recovers_without_network(assets, monkeypatch):
    (assets/'config.json.part').write_bytes(PAYLOAD)
    monkeypatch.setattr(speech_setup,'urlopen',lambda *_a,**_kw:pytest.fail('A verified partial needs no download'))
    speech_setup.download_asset(assets,'config.json',item())
    assert (assets/'config.json').read_bytes()==PAYLOAD and not (assets/'config.json.part').exists()


def test_existing_corrupt_final_is_preserved_not_silently_replaced(assets, monkeypatch):
    (assets/'config.json').write_bytes(b'preserve invalid original')
    monkeypatch.setattr(speech_setup,'urlopen',lambda *_a,**_kw:pytest.fail('Must fail before network'))
    with pytest.raises(RuntimeError):speech_setup.download_asset(assets,'config.json',item())
    assert (assets/'config.json').read_bytes()==b'preserve invalid original'


@pytest.mark.parametrize('where',['final','partial','parent'])
def test_symlinked_asset_paths_do_not_follow_or_overwrite_targets(tmp_path, assets, monkeypatch, where):
    outside=tmp_path/'outside';outside.mkdir();original=outside/'keep';original.write_text('preserve')
    if where=='parent':
        (assets/'voices').symlink_to(outside,target_is_directory=True);name='voices/test.pt'
    else:
        name='config.json';(assets/(name+('.part' if where=='partial' else ''))).symlink_to(original)
    monkeypatch.setattr(speech_setup,'urlopen',lambda *_a,**_kw:pytest.fail('Symlink refusal precedes network'))
    with pytest.raises(RuntimeError):speech_setup.download_asset(assets,name,item())
    assert original.read_text()=='preserve' and not (outside/'test.pt').exists()


@pytest.mark.parametrize('name',['../outside','/absolute','voices/../../outside','voices\\escape','.', 'voices//test.pt'])
def test_pinned_asset_path_cannot_escape_runtime(assets,name):
    with pytest.raises(RuntimeError):speech_setup._asset_target(assets,name)


def test_setup_refuses_existing_unmarked_or_symlinked_runtime(tmp_path):
    target=tmp_path/'existing';target.mkdir();keep=target/'keep';keep.write_text('preserve')
    with pytest.raises(SystemExit):speech_setup.setup(target)
    alias=tmp_path/'alias';alias.symlink_to(target,target_is_directory=True)
    with pytest.raises(SystemExit):speech_setup.setup(alias)
    assert keep.read_text()=='preserve' and not (target/'RORO-SPEECH-RUNTIME').exists()


def test_installation_lock_is_exclusive_and_released_after_failure(tmp_path):
    with pytest.raises(RuntimeError):
        with speech_setup._installation_lock(tmp_path):
            with speech_setup._installation_lock(tmp_path):pass
    with speech_setup._installation_lock(tmp_path):pass


def test_setup_dedicated_env_pins_and_receipt_without_real_install(tmp_path,monkeypatch):
    backend=tmp_path/'backend';backend.mkdir();(backend/'requirements-speech-local.lock.txt').write_text('kokoro==0.9.4\n')
    manifest={'model':'hexgrad/Kokoro-82M','model_revision':'a'*40,'assets':{'config.json':item()}}
    (backend/'speech-assets.json').write_text(json.dumps(manifest));monkeypatch.setattr(speech_setup,'BACKEND',backend)
    class Builder:
        def __init__(self,**kw):assert kw=={'with_pip':True,'system_site_packages':False}
        def create(self,path):
            path.mkdir();(path/'bin').mkdir();(path/'bin/python').write_text('not an executable test fixture')
            (path/'pyvenv.cfg').write_text('include-system-site-packages = false\n')
    monkeypatch.setattr(speech_setup.venv,'EnvBuilder',Builder);calls=[]
    def run(argv,**kw):
        calls.append((argv,kw));return SimpleNamespace(stdout='[{"name":"kokoro","version":"0.9.4"}]')
    monkeypatch.setattr(speech_setup.subprocess,'run',run);download(monkeypatch)
    monkeypatch.setenv('PIP_TARGET',str(tmp_path/'must-not-touch-working-model'))
    monkeypatch.setenv('PYTHONPATH',str(tmp_path/'must-not-import'))
    runtime=tmp_path/'new-speech';speech_setup.setup(runtime)
    assert (runtime/'assets/config.json').read_bytes()==PAYLOAD
    receipt=json.loads((runtime/'setup-receipt.json').read_text());assert receipt['installed_packages'][0]['version']=='0.9.4'
    assert receipt['existing_working_runtime_modified'] is False
    assert all(c[0][0]==str(runtime/'tts-env/bin/python') and c[0][1:4]==['-I','-m','pip'] for c in calls)
    assert all('PIP_TARGET' not in kw['env'] and 'PYTHONPATH' not in kw['env'] and kw['env']['PIP_CONFIG_FILE']==os.devnull for _,kw in calls)
    assert '--index-url' in calls[0][0] and 'https://pypi.org/simple' in calls[0][0]


def test_setup_refuses_symlinked_environment_before_pip(tmp_path,monkeypatch):
    backend=tmp_path/'backend';backend.mkdir();(backend/'speech-assets.json').write_text(json.dumps({'model':'hexgrad/Kokoro-82M','model_revision':'a'*40,'assets':{'config.json':item()}}));monkeypatch.setattr(speech_setup,'BACKEND',backend)
    runtime=tmp_path/'speech';runtime.mkdir();(runtime/'RORO-SPEECH-RUNTIME').write_text(speech_setup.MARKER)
    old=tmp_path/'working-model';old.mkdir();(runtime/'tts-env').symlink_to(old,target_is_directory=True)
    monkeypatch.setattr(speech_setup.subprocess,'run',lambda *_a,**_kw:pytest.fail('No install into existing runtime'))
    with pytest.raises(RuntimeError):speech_setup.setup(runtime)
    assert list(old.iterdir())==[]
