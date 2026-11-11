"""Repeatable synthetic phone/recorder formats and decoder allocation limits."""
import json
from pathlib import Path
import shutil
import subprocess

import numpy as np
import pytest
import soundfile as sf

import app.services.voice_worker as worker


@pytest.fixture
def encoded(tmp_path):
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg or not shutil.which("ffprobe"):
        pytest.skip("local recorder codecs require ffmpeg/ffprobe")
    def make(suffix="wav", codec="pcm_s16le", channels=1, rate=48000, seconds=.25):
        signal = .1 * np.sin(2 * np.pi * 440 * np.arange(int(rate * seconds)) / rate)
        audio = np.stack([signal] * channels, axis=1)
        source, result = tmp_path / "source.wav", tmp_path / ("synthetic." + suffix)
        sf.write(source, audio, rate)
        subprocess.run([ffmpeg, "-v", "error", "-nostdin", "-y", "-i", str(source), "-c:a", codec, str(result)],
                       capture_output=True, check=True, timeout=10)
        return result
    return make


@pytest.mark.parametrize("suffix,codec", [("wav", "pcm_s16le"), ("webm", "libopus"), ("ogg", "libopus"), ("m4a", "aac"), ("mp3", "libmp3lame")])
def test_real_recorder_codecs_decode_to_bounded_mono_16khz(encoded, suffix, codec):
    path = encoded(suffix, codec, channels=2)
    audio = worker.decode_recording(path, 1)
    assert audio.dtype == np.float32 and audio.ndim == 1
    assert len(audio) / 16000 == pytest.approx(.25, abs=.04)
    assert np.all(np.isfinite(audio)) and np.max(np.abs(audio)) > .05


@pytest.mark.parametrize("changes", [{"channels": 3}, {"rate": 192000}, {"seconds": 2}])
def test_invalid_source_limits_rejected_before_pcm_allocation(encoded, monkeypatch, changes):
    path = encoded(**changes); original = worker._bounded_codec_output; commands = []
    def record(command, *args):
        commands.append(Path(command[0]).name)
        return original(command, *args)
    monkeypatch.setattr(worker, "_bounded_codec_output", record)
    with pytest.raises(ValueError):
        worker.decode_recording(path, 1)
    assert commands == ["ffprobe"]


def test_unknown_mediarecorder_duration_still_checks_actual_decoded_frames(tmp_path, monkeypatch):
    path = tmp_path / "synthetic.webm"; path.write_bytes(b"synthetic")
    metadata = {"streams": [{"codec_type": "audio", "channels": 1, "sample_rate": "48000"}]}
    count = 0
    def fake(command, maximum, timeout):
        nonlocal count
        count += 1
        if count == 1:
            return json.dumps(metadata).encode()
        assert maximum == 16001 * 4 and "-protocol_whitelist" in command
        return bytes(16001 * 4)
    monkeypatch.setattr(worker, "_bounded_codec_output", fake)
    with pytest.raises(ValueError):
        worker.decode_recording(path, 1)
    assert count == 2


def test_disguised_playlist_cannot_fetch_external_media(tmp_path):
    path = tmp_path / "recording.webm"
    path.write_text("#EXTM3U\nhttps://never-contact.invalid/private.wav\n")
    with pytest.raises(ValueError):
        worker.decode_recording(path, 1)


def test_oversized_encoded_audio_rejected_before_probe(tmp_path, monkeypatch):
    path = tmp_path / "recording.wav"; path.write_bytes(bytes(4 * 1024 * 1024 + 1))
    monkeypatch.setattr(worker, "_bounded_codec_output", lambda *args: pytest.fail("Oversized input reached codec"))
    with pytest.raises(ValueError):
        worker.decode_recording(path, 1)
