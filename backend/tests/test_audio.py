import io
import wave

import numpy as np
import pytest
from fastapi.testclient import TestClient

from app.main import app, settings
from app.schemas import AudioMetrics
from app.services.audio import assess_recording

client = TestClient(app)


def make_wav(freq: float = 440.0, seconds: float = 1.0, amplitude: float = 0.5, rate: int = 22050) -> bytes:
    t = np.linspace(0, seconds, int(rate * seconds), endpoint=False)
    samples = np.clip(amplitude * np.sin(2 * np.pi * freq * t), -1.0, 1.0)
    pcm = (samples * 32767).astype(np.int16)
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(rate)
        handle.writeframes(pcm.tobytes())
    return buffer.getvalue()


def metrics(**overrides) -> AudioMetrics:
    base = dict(
        duration_seconds=10.0,
        sample_rate_hz=48000,
        bpm=120.0,
        key_estimate="A",
        rms_dbfs=-18.0,
        peak_dbfs=-6.0,
        clipping_percent=0.0,
        silence_percent=0.0,
        spectral_centroid_hz=2000.0,
    )
    base.update(overrides)
    return AudioMetrics(**base)


def test_valid_wav_is_analyzed() -> None:
    response = client.post(
        "/api/v1/audio/analyze",
        files={"file": ("tone.wav", make_wav(), "audio/wav")},
    )
    assert response.status_code == 200
    data = response.json()
    assert data["filename"] == "tone.wav"
    assert data["metrics"]["sample_rate_hz"] == 22050
    assert data["metrics"]["duration_seconds"] == pytest.approx(1.0, abs=0.05)
    assert data["metrics"]["peak_dbfs"] == pytest.approx(-6.0, abs=0.5)
    assert data["suggestions"]


def test_extension_is_accepted_without_audio_content_type() -> None:
    response = client.post(
        "/api/v1/audio/analyze",
        files={"file": ("tone.wav", make_wav(), "application/octet-stream")},
    )
    assert response.status_code == 200


def test_clipped_audio_triggers_warning() -> None:
    response = client.post(
        "/api/v1/audio/analyze",
        files={"file": ("loud.wav", make_wav(amplitude=3.0), "audio/wav")},
    )
    assert response.status_code == 200
    data = response.json()
    assert data["metrics"]["clipping_percent"] > 0.1
    assert any("clipping" in warning.lower() for warning in data["warnings"])


def test_corrupt_audio_returns_error() -> None:
    response = client.post(
        "/api/v1/audio/analyze",
        files={"file": ("broken.wav", b"definitely not a wav file", "audio/wav")},
    )
    assert response.status_code == 422
    assert "decode" in response.json()["detail"].lower()


def test_oversized_upload_rejected(monkeypatch) -> None:
    monkeypatch.setattr(settings, "max_upload_mb", 0)
    response = client.post(
        "/api/v1/audio/analyze",
        files={"file": ("tone.wav", make_wav(), "audio/wav")},
    )
    assert response.status_code == 413


def test_assess_clean_recording_has_no_warnings() -> None:
    warnings, suggestions = assess_recording(metrics())
    assert warnings == []
    assert any("usable" in text for text in suggestions)


@pytest.mark.parametrize(
    "overrides, expected",
    [
        ({"clipping_percent": 2.0}, "clipping"),
        ({"rms_dbfs": -50.0}, "very low"),
        ({"sample_rate_hz": 22050}, "sample rate"),
        ({"silence_percent": 60.0}, "silent"),
    ],
)
def test_assess_flags_problems(overrides, expected) -> None:
    warnings, _ = assess_recording(metrics(**overrides))
    assert any(expected in warning.lower() for warning in warnings)


def test_assess_comments_on_tonal_balance() -> None:
    _, dark = assess_recording(metrics(spectral_centroid_hz=400.0))
    _, bright = assess_recording(metrics(spectral_centroid_hz=6000.0))
    assert any("dark" in text for text in dark)
    assert any("bright" in text for text in bright)
