"""Invalid worker input must fail before neural imports, allocation or network."""
import json
from pathlib import Path
import subprocess
import sys

import pytest

WORKER = Path(__file__).resolve().parents[1] / 'scripts/speech_worker.py'


@pytest.mark.parametrize('message', [
    [], {'id': 'valid', 'text': 'Hello', 'voice': 'unapproved_voice'},
    {'id': 'valid', 'text': '<speak>hello</speak>', 'voice': 'af_heart'},
    {'id': 'valid', 'text': '[hello](/injected/)', 'voice': 'am_michael'},
    {'id': 'valid', 'text': 'x'*701, 'voice': 'af_heart'},
    {'id': '../not-a-correlation', 'text': 'hello', 'voice': 'af_heart'},
])
def test_invalid_input_needs_no_models_or_neural_environment(tmp_path, message):
    result = subprocess.run([sys.executable, str(WORKER), '--assets', str(tmp_path / 'missing-assets')],
        input=json.dumps(message)+'\n', text=True, capture_output=True, timeout=5)
    assert result.returncode == 0 and not result.stderr
    assert json.loads(result.stdout)['error'] == 'speech_input_invalid'
    assert 'audio_base64' not in json.loads(result.stdout)
