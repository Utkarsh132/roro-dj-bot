"""Private CPU-only Kokoro worker; JSON-lines over inherited pipes, no server.

Run only with the isolated speech environment. Never downloads at request time,
imports Gemma, executes answer markup or accepts arbitrary voice/model paths.
The parent owns process-group cancellation and the single synthesis permit.
"""
from __future__ import annotations
import argparse
import base64
import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import re
import sys
import time
import wave

RATE = 24000
VOICES = frozenset({'af_heart', 'am_michael'})
MAX_TEXT = 700


def validate_message(message: object) -> tuple[str, str, str]:
    if not isinstance(message, dict):
        raise ValueError('speech_input_invalid')
    identifier, text, voice = message.get('id'), message.get('text'), message.get('voice')
    if (not isinstance(identifier, str) or not re.fullmatch(r'[a-zA-Z0-9:_-]{1,128}', identifier)
            or not isinstance(text, str) or not text.strip() or len(text) > MAX_TEXT
            or not isinstance(voice, str) or voice not in VOICES
            or any(x in text for x in ('[', ']', '<', '>', '\x00'))):
        raise ValueError('speech_input_invalid')
    return identifier, text, voice


def checked_assets(directory: Path) -> dict:
    directory = directory.resolve(strict=True)
    manifest = json.loads((directory / 'manifest.json').read_text())
    if manifest.get('model') != 'hexgrad/Kokoro-82M' or manifest.get('sample_rate') != RATE:
        raise ValueError('speech_assets_invalid')
    for name in ('config.json', 'kokoro-v1_0.pth', 'voices/af_heart.pt', 'voices/am_michael.pt'):
        target = directory / name
        if not target.is_file() or target.is_symlink():
            raise ValueError('speech_assets_invalid')
        if hashlib.sha256(target.read_bytes()).hexdigest() != manifest['assets'][name]['sha256']:
            raise ValueError('speech_assets_invalid')
    return manifest


class Synthesizer:
    def __init__(self, assets: Path):
        checked_assets(assets)
        os.environ.update(HF_HUB_OFFLINE='1', TRANSFORMERS_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1',
                          TOKENIZERS_PARALLELISM='false', OMP_NUM_THREADS='1', MKL_NUM_THREADS='1')
        # Suppress third-party logging that can contain source text/phonemes.
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            import torch
            torch.set_num_threads(1)
            torch.set_num_interop_threads(1)
            from loguru import logger
            logger.remove()
            import spacy
            if not spacy.util.is_package('en_core_web_sm'):
                raise ValueError('speech_assets_invalid')
            import espeakng_loader
            from phonemizer.backend.espeak.wrapper import EspeakWrapper
            EspeakWrapper.set_library(espeakng_loader.get_library_path())
            os.environ['ESPEAK_DATA_PATH'] = espeakng_loader.get_data_path()
            from kokoro import KModel, KPipeline
            self.model = KModel(repo_id='hexgrad/Kokoro-82M', config=str(assets / 'config.json'),
                                model=str(assets / 'kokoro-v1_0.pth')).to('cpu').eval()
            self.pipeline = KPipeline(lang_code='a', repo_id='hexgrad/Kokoro-82M', model=False, device='cpu')
            self.packs = {voice: torch.load(assets / 'voices' / (voice + '.pt'), map_location='cpu', weights_only=True)
                          for voice in VOICES}
            self.torch = torch

    def synthesize(self, text: str, voice: str) -> dict:
        if not isinstance(text, str) or not text.strip() or len(text) > MAX_TEXT or voice not in VOICES:
            raise ValueError('speech_input_invalid')
        # Prepared plain text only. Never let Kokoro's markdown phoneme syntax
        # turn answer text into synthesis controls.
        if any(x in text for x in ('[', ']', '<', '>')) or '\x00' in text:
            raise ValueError('speech_input_invalid')
        started = time.perf_counter()
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            _, tokens = self.pipeline.g2p(text)
            if not tokens:
                raise ValueError('speech_coverage_failed')
            # Every lexical token needs pronunciation; punctuation may be silent.
            for token in tokens:
                if any(c.isalnum() for c in token.text) and not token.phonemes:
                    raise ValueError('speech_coverage_failed')
            pieces = list(self.pipeline.en_tokenize(tokens))
            covered = ' '.join(gs for gs, _, _ in pieces)
            if re.sub(r'\s+', '', covered) != re.sub(r'\s+', '', text):
                raise ValueError('speech_coverage_failed')
            audio = []
            with self.torch.inference_mode():
                for _, phonemes, _ in pieces:
                    if not phonemes or len(phonemes) > 510:
                        raise ValueError('speech_coverage_failed')
                    # Call the model directly after checking the entire phoneme
                    # segment; the pipeline's implicit truncation is not used.
                    output = self.model(phonemes, self.packs[voice][len(phonemes)-1], speed=1.0)
                    audio.append(output.detach().cpu().numpy())
            import numpy as np
            samples = np.concatenate(audio).astype(np.float32)
            if not np.isfinite(samples).all() or not 2400 <= len(samples) <= RATE * 120:
                raise ValueError('speech_audio_invalid')
            rms = float(np.sqrt(np.mean(samples.astype(np.float64)**2)))
            if rms < .0001:
                raise ValueError('speech_audio_invalid')
            # One fixed gain for both voices; no per-chunk loudness pumping.
            pcm = (np.clip(samples * .9, -1, 1) * 32767).round().astype('<i2')
            buffer = io.BytesIO()
            with wave.open(buffer, 'wb') as wav:
                wav.setnchannels(1); wav.setsampwidth(2); wav.setframerate(RATE); wav.writeframes(pcm.tobytes())
        return {'ok': True, 'audio_base64': base64.b64encode(buffer.getvalue()).decode('ascii'),
                'sample_rate': RATE, 'duration_ms': round(len(samples)/RATE*1000, 3), 'coverage_ok': True,
                'synthesis_ms': round((time.perf_counter()-started)*1000, 3), 'rms': rms,
                'phoneme_segments': len(pieces)}


def main():
    parser = argparse.ArgumentParser(); parser.add_argument('--assets', required=True)
    args = parser.parse_args(); synth = None
    for raw in iter(lambda: sys.stdin.buffer.readline(32769), b''):
        identifier = None
        try:
            if len(raw) > 32768 or not raw.endswith(b'\n'):
                raise ValueError('speech_input_invalid')
            message = json.loads(raw)
            identifier, text, voice = validate_message(message)
            if synth is None:
                synth = Synthesizer(Path(args.assets))
            result = synth.synthesize(text, voice)
            result['id'] = identifier
        except Exception as exc:
            safe_codes = {'speech_assets_invalid', 'speech_input_invalid', 'speech_coverage_failed', 'speech_audio_invalid'}
            code = str(exc) if isinstance(exc, ValueError) and str(exc) in safe_codes else 'speech_worker_unavailable'
            result = {'id': identifier, 'ok': False, 'error': code}
        sys.stdout.write(json.dumps(result, separators=(',', ':')) + '\n'); sys.stdout.flush()


if __name__ == '__main__':
    main()
