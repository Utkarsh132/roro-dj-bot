import asyncio
import io
from dataclasses import replace
import wave

import numpy as np
import pytest

from app.services.audio import AudioLimits, _bounded_decode, analyze_audio_bytes, analyze_audio_isolated
from app.services.admission import WorkDeadlineExceeded


def wav(seconds=0.1, rate=22050, channels=1):
    stream = io.BytesIO()
    with wave.open(stream, "wb") as handle:
        handle.setnchannels(channels)
        handle.setsampwidth(2)
        handle.setframerate(rate)
        handle.writeframes(np.zeros((int(seconds * rate), channels), dtype=np.int16).tobytes())
    return stream.getvalue()


@pytest.mark.parametrize("data,limits,reason", [
    (wav(seconds=2), AudioLimits(max_duration_seconds=1), "seconds"),
    (wav(rate=192000), AudioLimits(), "sample rate"),
    (wav(channels=3), AudioLimits(), "channels"),
])
def test_reject_unsupported_decoded_resource_bound_before_read(tmp_path, data, limits, reason):
    path = tmp_path / "input.wav"
    path.write_bytes(data)
    with pytest.raises(ValueError, match=reason):
        _bounded_decode(str(path), limits)


def test_compressed_container_actual_decode_is_bounded(tmp_path):
    import soundfile as sf
    path = tmp_path / "high-compression.flac"
    sf.write(path, np.zeros(22050 * 2), 22050)
    assert path.stat().st_size < 1000
    with pytest.raises(ValueError, match="seconds"):
        _bounded_decode(str(path), AudioLimits(max_duration_seconds=1))


def test_corrupt_decode_and_byte_limit(tmp_path):
    path = tmp_path / "broken.wav"
    path.write_bytes(b"bad")
    with pytest.raises(ValueError, match="decode"):
        _bounded_decode(str(path), AudioLimits())
    with pytest.raises(ValueError, match="allowed size"):
        analyze_audio_bytes(b"ab", "input.wav", AudioLimits(max_bytes=1))


@pytest.mark.asyncio
async def test_isolated_worker_corrupt_file_returns_safe_error():
    with pytest.raises(ValueError, match="decode"):
        await analyze_audio_isolated(b"corrupt", "input.wav")


@pytest.mark.asyncio
async def test_isolated_worker_timeout_is_killed_and_temp_directory_removed(monkeypatch):
    import app.services.audio as module
    created = []
    original = module.tempfile.TemporaryDirectory

    def directory(*args, **kwargs):
        result = original(*args, **kwargs)
        created.append(result.name)
        return result

    monkeypatch.setattr(module.tempfile, "TemporaryDirectory", directory)
    with pytest.raises(WorkDeadlineExceeded):
        await analyze_audio_isolated(wav(), "input.wav", AudioLimits(timeout_seconds=0.001))
    from pathlib import Path
    assert created and all(not Path(path).exists() for path in created)
    assert not any(child.name.startswith("SpawnProcess") for child in module.multiprocessing.active_children())


@pytest.mark.asyncio
async def test_isolated_worker_cancel_propagates_and_reaps_child(monkeypatch):
    import app.services.audio as module
    created = []
    original = module.tempfile.TemporaryDirectory

    def directory(*args, **kwargs):
        result = original(*args, **kwargs)
        created.append(result.name)
        return result

    monkeypatch.setattr(module.tempfile, "TemporaryDirectory", directory)
    task = asyncio.create_task(analyze_audio_isolated(wav(), "input.wav"))
    await asyncio.sleep(0.04)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    from pathlib import Path
    assert created and all(not Path(path).exists() for path in created)
    assert not any(child.name.startswith("SpawnProcess") for child in module.multiprocessing.active_children())
