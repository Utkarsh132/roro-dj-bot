"""Real packaged local VAD on synthetic non-speech; no Whisper inference.

All signals are generated here. No microphone samples or private transcripts
are read, and no model download or external service is used.
"""
from types import SimpleNamespace
from unittest.mock import Mock

import numpy as np
import pytest

import app.services.voice_worker as worker


def non_speech(kind: str) -> np.ndarray:
    rate, seconds = 16000, 3
    count = rate * seconds
    time = np.arange(count) / rate
    rng = np.random.default_rng(20261022)
    if kind == "zero":
        signal = np.zeros(count)
    elif kind == "near_zero":
        signal = rng.normal(0, 1e-6, count)
    elif kind == "white_noise":
        signal = rng.normal(0, .08, count)
    elif kind == "fan_noise":
        frequencies = np.fft.rfftfreq(count, 1 / rate)
        spectrum = np.fft.rfft(rng.normal(0, 1, count))
        spectrum[frequencies > 450] = 0
        rumble = np.fft.irfft(spectrum, n=count)
        rumble *= .03 / np.sqrt(np.mean(rumble ** 2))
        signal = .06 * np.sin(2 * np.pi * 60 * time) + .025 * np.sin(2 * np.pi * 120 * time) + rumble
    elif kind == "tone":
        signal = .2 * np.sin(2 * np.pi * 440 * time)
    elif kind == "impulses":
        signal = np.zeros(count)
        signal[np.arange(1000, count, 3900)] = .8
    elif kind == "keyboard_bursts":
        signal = np.zeros(count)
        for start in np.arange(1600, count - 700, 3700):
            size = 600
            burst = rng.normal(0, .13, size) * np.exp(-np.arange(size) / 90)
            signal[start:start + size] += burst
    else:
        raise ValueError(kind)
    return np.asarray(signal, dtype=np.float32)


@pytest.mark.parametrize("kind", ["zero", "near_zero", "white_noise", "fan_noise", "tone", "impulses", "keyboard_bursts"])
def test_real_local_speech_gate_rejects_synthetic_non_speech(kind):
    pytest.importorskip("faster_whisper.vad")
    signal = non_speech(kind)
    assert signal.ndim == 1 and np.all(np.isfinite(signal))
    with pytest.raises(worker.NoSpeech):
        worker.speech_samples(signal)


def test_no_speech_prevents_whisper_model_construction_or_decoding(monkeypatch, capsys):
    module = pytest.importorskip("faster_whisper")
    recognizer = Mock(side_effect=AssertionError("Whisper model must not be loaded for non-speech"))
    monkeypatch.setattr(module, "WhisperModel", recognizer)
    monkeypatch.setattr(worker, "decode_recording", lambda *_: non_speech("fan_noise"))
    def rejected(_):
        raise worker.NoSpeech()
    monkeypatch.setattr(worker, "speech_samples", rejected)
    monkeypatch.setattr(worker.sys, "argv", ["voice_worker", "/synthetic/recording.wav", "/synthetic/model", "45"])
    with pytest.raises(worker.NoSpeech):
        worker.main()
    recognizer.assert_not_called()
    captured = capsys.readouterr()
    assert captured.out == "" and captured.err == ""


def test_detected_speech_not_discarded_before_decoder_and_no_private_diagnostics(monkeypatch, capsys):
    module = pytest.importorskip("faster_whisper")
    original = np.full(16000, .02, dtype=np.float32)
    voiced = np.full(8000, .03, dtype=np.float32)
    model = Mock()
    model.transcribe.return_value = ([SimpleNamespace(text="synthetic recognized phrase", no_speech_prob=.05,
        avg_logprob=-.1, compression_ratio=1.0)], SimpleNamespace())
    constructor = Mock(return_value=model)
    monkeypatch.setattr(module, "WhisperModel", constructor)
    monkeypatch.setattr(worker, "decode_recording", lambda *_: original)
    monkeypatch.setattr(worker, "speech_samples", lambda _: voiced)
    monkeypatch.setattr(worker.sys, "argv", ["voice_worker", "/synthetic/recording.wav", "/synthetic/model", "45"])
    worker.main()
    constructor.assert_called_once()
    assert np.array_equal(model.transcribe.call_args.args[0], voiced)
    captured = capsys.readouterr()
    import json
    assert json.loads(captured.out)["text"] == "synthetic recognized phrase"
    assert captured.err == ""


@pytest.mark.parametrize("change", [{"no_speech_prob": .9}, {"avg_logprob": -1.5}, {"compression_ratio": 3.0}])
def test_low_confidence_or_repetitive_decoder_result_does_not_become_composer_text(monkeypatch, capsys, change):
    module = pytest.importorskip("faster_whisper")
    voiced = np.full(16000, .02, dtype=np.float32)
    fields = {"text": "synthetic rejected phrase", "no_speech_prob": .05, "avg_logprob": -.1, "compression_ratio": 1.0}
    fields.update(change)
    model = Mock(); model.transcribe.return_value = ([SimpleNamespace(**fields)], SimpleNamespace())
    monkeypatch.setattr(module, "WhisperModel", Mock(return_value=model))
    monkeypatch.setattr(worker, "decode_recording", lambda *_: voiced)
    monkeypatch.setattr(worker, "speech_samples", lambda _: voiced)
    monkeypatch.setattr(worker.sys, "argv", ["voice_worker", "/synthetic/recording.wav", "/synthetic/model", "45"])
    with pytest.raises(worker.NoSpeech):
        worker.main()
    captured = capsys.readouterr()
    assert captured.out == "" and captured.err == ""
