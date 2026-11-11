"""Synthetic phone codec and resource/cancellation tests; no existing uploads."""
import asyncio
import os
from pathlib import Path
import shutil
import subprocess
import sys

import numpy as np
import pytest
import soundfile as sf

from app.services.audio import AudioLimits, _bounded_codec_output, _bounded_decode, analyze_audio_bytes


@pytest.fixture
def encode(tmp_path):
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg or not shutil.which("ffprobe"):
        pytest.skip("phone codec integration requires FFmpeg and ffprobe")

    def make(suffix="m4a", codec="aac", rate=48000, channels=2, seconds=0.2):
        count = int(rate * seconds)
        tone = 0.2 * np.sin(2 * np.pi * 440 * np.arange(count) / rate)
        signal = np.stack([tone * (1 - index * 0.15) for index in range(channels)], axis=1)
        source = tmp_path / "synthetic.wav"
        sf.write(source, signal, rate, subtype="PCM_16")
        target = tmp_path / f"synthetic.{suffix}"
        subprocess.run([ffmpeg, "-v", "error", "-nostdin", "-y", "-i", str(source),
                        "-c:a", codec, str(target)], check=True, timeout=10, capture_output=True)
        return target
    return make


@pytest.mark.parametrize("suffix,codec", [("m4a", "aac"), ("aac", "aac"), ("m4a", "alac")])
def test_real_phone_codec_preserves_rate_channels_and_measured_amplitude(encode, suffix, codec):
    path = encode(suffix=suffix, codec=codec)
    channels, rate = _bounded_decode(str(path), AudioLimits())
    assert rate == 48000 and channels.shape[1] == 2
    assert len(channels) / rate == pytest.approx(0.2, abs=0.04)
    # ADTS AAC retains encoder delay/padding. Compare the middle of the tone,
    # rather than pretending a short padded file has the WAV's whole-file RMS.
    middle = channels[int(rate * 0.06):int(rate * 0.17)]
    rms = np.sqrt(np.mean(middle.astype(np.float64) ** 2, axis=0))
    assert rms[0] == pytest.approx(0.2 / np.sqrt(2), abs=0.01)
    assert rms[1] < rms[0] and np.all(np.isfinite(channels))


def test_phone_measurements_are_actual_source_channel_evidence(encode):
    path = encode(codec="alac")
    response = analyze_audio_bytes(path.read_bytes(), path.name)
    source = response.measurements.source
    assert source.sample_rate_hz == 48000 and source.channel_count == 2
    assert source.duration_seconds == pytest.approx(0.2, abs=0.001)
    assert response.measurements.channels[0].rms_dbfs == pytest.approx(-16.99, abs=0.1)
    assert response.measurements.channels[1].rms_dbfs < response.measurements.channels[0].rms_dbfs


@pytest.mark.parametrize("changes,reason", [
    ({"seconds": 2}, "seconds"), ({"channels": 3}, "channels"),
    ({"rate": 192000, "codec": "alac"}, "sample rate"),
])
def test_phone_metadata_rejected_before_pcm_decode(encode, monkeypatch, changes, reason):
    import app.services.audio as module
    path = encode(**changes)
    original = module._bounded_codec_output
    calls = []
    def record(command, *args):
        calls.append(Path(command[0]).name)
        return original(command, *args)
    monkeypatch.setattr(module, "_bounded_codec_output", record)
    with pytest.raises(ValueError, match=reason):
        _bounded_decode(str(path), AudioLimits(max_duration_seconds=1))
    assert calls == ["ffprobe"]


def test_corrupt_phone_data_and_renamed_playlist_are_denied(tmp_path):
    path = tmp_path / "synthetic.m4a"
    for data in [b"corrupt", b"#EXTM3U\nhttp://127.0.0.1/private\n"]:
        path.write_bytes(data)
        with pytest.raises(ValueError, match="decode"):
            _bounded_decode(str(path), AudioLimits())


def test_codec_output_size_and_time_are_bounded():
    with pytest.raises(ValueError, match="output"):
        _bounded_codec_output([sys.executable, "-c", "import sys; sys.stdout.buffer.write(b'a' * 10000)"], 128, 2)
    with pytest.raises(ValueError, match="time limit"):
        _bounded_codec_output([sys.executable, "-c", "import time; time.sleep(10)"], 128, 0.03)


def test_metadata_duration_cannot_bypass_actual_decoded_sample_bound(encode, monkeypatch):
    import app.services.audio as module
    path = encode(seconds=2)
    original = module._bounded_codec_output
    def spoof(command, *args):
        result = original(command, *args)
        if Path(command[0]).name == "ffprobe":
            import json
            metadata = json.loads(result)
            metadata["streams"][0]["duration"] = "0.5"
            metadata["format"]["duration"] = "0.5"
            return json.dumps(metadata).encode()
        return result
    monkeypatch.setattr(module, "_bounded_codec_output", spoof)
    with pytest.raises(ValueError, match="seconds|output"):
        _bounded_decode(str(path), AudioLimits(max_duration_seconds=1))


def test_missing_phone_decoder_returns_safe_actionable_failure(encode, monkeypatch):
    import app.services.audio as module
    path = encode()
    monkeypatch.setattr(module.shutil, "which", lambda _: None)
    with pytest.raises(ValueError, match="unavailable"):
        _bounded_decode(str(path), AudioLimits())


def test_phone_container_with_video_is_denied(encode, tmp_path):
    audio = encode()
    path = tmp_path / "video-disguised-as-audio.m4a"
    subprocess.run([shutil.which("ffmpeg"), "-v", "error", "-nostdin", "-f", "lavfi", "-i",
                    "color=size=16x16:rate=10:duration=0.2", "-i", str(audio), "-c:v", "mpeg4",
                    "-c:a", "copy", "-f", "mp4", str(path)], check=True, timeout=10, capture_output=True)
    with pytest.raises(ValueError, match="no video"):
        _bounded_decode(str(path), AudioLimits())


def test_nonfinite_phone_pcm_is_denied(encode, monkeypatch):
    import app.services.audio as module
    path = encode()
    original = module._bounded_codec_output
    def nonfinite(command, *args):
        return np.array([np.inf, np.nan], dtype="<f4").tobytes() if Path(command[0]).name == "ffmpeg" else original(command, *args)
    monkeypatch.setattr(module, "_bounded_codec_output", nonfinite)
    with pytest.raises(ValueError, match="non-finite"):
        _bounded_decode(str(path), AudioLimits())


@pytest.mark.asyncio
async def test_phone_cancellation_reaps_codec_descendant_and_removes_private_temp(encode, tmp_path, monkeypatch):
    if not hasattr(os, "killpg"):
        pytest.skip("process-group cancellation is POSIX-specific")
    import app.services.audio as module
    path = encode()
    real_probe = shutil.which("ffprobe")
    fake = tmp_path / "bin"
    fake.mkdir()
    # Probe signals its PID after the isolated worker has spawned it. Deliberately
    # ignore TERM to verify parent cleanup also kills surviving descendants.
    pid_file = tmp_path / "codec.pid"
    probe = fake / "ffprobe"
    probe.write_text(f"#!/usr/bin/env python3\nimport os,signal,time\nfrom pathlib import Path\nsignal.signal(signal.SIGTERM, signal.SIG_IGN)\np=Path({str(pid_file)!r});ready=p.with_suffix('.ready');ready.write_text(str(os.getpid()));ready.replace(p)\ntime.sleep(30)\n")
    probe.chmod(0o700)
    (fake / "ffmpeg").symlink_to(shutil.which("ffmpeg"))
    monkeypatch.setenv("PATH", f"{fake}{os.pathsep}{os.environ['PATH']}")
    created = []
    original = module.tempfile.TemporaryDirectory
    def directory(*args, **kwargs):
        value = original(*args, **kwargs)
        created.append(value.name)
        return value
    monkeypatch.setattr(module.tempfile, "TemporaryDirectory", directory)
    task = asyncio.create_task(module.analyze_audio_isolated(path.read_bytes(), path.name))
    for _ in range(400):
        if pid_file.exists(): break
        await asyncio.sleep(0.025)
    if not pid_file.exists():
        task.cancel()
        try: await task
        except (asyncio.CancelledError, ValueError): pass
        pytest.fail(f"codec did not start; real probe available: {bool(real_probe)}")
    # Atomic readiness marker prevents observing an empty PID file.
    pid = int(pid_file.read_text())
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    for _ in range(100):
        try: os.kill(pid, 0)
        except ProcessLookupError: break
        await asyncio.sleep(0.01)
    else:
        # Linux can temporarily retain a dead orphan as a zombie; it cannot do
        # work and has no descriptors, unlike an unreaped running decoder.
        stat = Path(f"/proc/{pid}/stat")
        assert stat.exists() and stat.read_text().split()[2] == "Z"
    assert created and all(not Path(directory).exists() for directory in created)
    assert not module.multiprocessing.active_children()
