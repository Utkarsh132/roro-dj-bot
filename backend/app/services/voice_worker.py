"""Short-lived CPU speech worker. stdout carries bounded result JSON only."""
from __future__ import annotations
import json
import math
from pathlib import Path
import shutil
import sys

import numpy as np

from app.services.audio import _bounded_codec_output


class WorkerUnavailable(Exception):
    pass


class NoSpeech(Exception):
    pass


def speech_samples(samples: np.ndarray) -> np.ndarray:
    """Require local speech activity before decoding; loud noise is not speech.

    The packaged Silero detector runs offline on one CPU thread. Select at
    least 250 ms of detected speech (padding excluded), then retain 150 ms
    either side. No audio, activity trace or recognizer text is persisted.
    """
    if (not len(samples) or not np.all(np.isfinite(samples))
            or float(np.sqrt(np.mean(samples.astype(np.float64) ** 2))) < .001):
        raise NoSpeech()
    try:
        from faster_whisper.vad import VadOptions, get_speech_timestamps
        chunks = get_speech_timestamps(samples, VadOptions(
            threshold=.6, min_speech_duration_ms=250,
            min_silence_duration_ms=300, speech_pad_ms=0), sampling_rate=16000)
    except Exception:
        raise WorkerUnavailable() from None
    if sum(chunk["end"] - chunk["start"] for chunk in chunks) < 4000:
        raise NoSpeech()
    windows = []
    for chunk in chunks:
        start, end = max(0, chunk["start"] - 2400), min(len(samples), chunk["end"] + 2400)
        if windows and start <= windows[-1][1]:
            windows[-1] = (windows[-1][0], end)
        else:
            windows.append((start, end))
    return np.concatenate([samples[start:end] for start, end in windows])


def decode_recording(path: Path, maximum: float) -> np.ndarray:
    formats = {".webm": "matroska,webm", ".m4a": "mov", ".ogg": "ogg", ".wav": "wav", ".mp3": "mp3"}
    if path.suffix not in formats or not path.is_file() or path.stat().st_size > 4 * 1024 * 1024:
        raise ValueError()
    ffprobe, ffmpeg = shutil.which("ffprobe"), shutil.which("ffmpeg")
    if not ffprobe or not ffmpeg:
        raise ValueError()
    inputs = ["-protocol_whitelist", "file,pipe", "-f", formats[path.suffix]]
    if path.suffix == ".m4a":
        inputs += ["-enable_drefs", "0", "-use_absolute_path", "0"]
    metadata = json.loads(_bounded_codec_output([
        ffprobe, "-v", "error", "-max_alloc", "33554432", "-probesize", str(4 * 1024 * 1024),
        "-analyzeduration", "2000000", *inputs, "-i", str(path),
        "-show_entries", "stream=codec_type,channels,sample_rate,duration:format=duration", "-of", "json",
    ], 65536, 5))
    streams = metadata.get("streams", [])
    if (len(streams) != 1 or streams[0].get("codec_type") != "audio"
            or not 1 <= int(streams[0]["channels"]) <= 2
            or not 8000 <= int(streams[0]["sample_rate"]) <= 96000):
        raise ValueError()
    # MediaRecorder WebM often omits duration. Bound actual decoded output
    # independently; never trust a missing or falsified container duration.
    duration = streams[0].get("duration", metadata.get("format", {}).get("duration"))
    if duration is not None and duration != "N/A":
        duration = float(duration)
        if not math.isfinite(duration) or not 0 < duration <= maximum:
            raise ValueError()
    count = int(maximum * 16000)
    raw = _bounded_codec_output([
        ffmpeg, "-v", "error", "-xerror", "-nostdin", "-max_alloc", "33554432",
        "-probesize", str(4 * 1024 * 1024), "-analyzeduration", "2000000", "-threads", "1",
        *inputs, "-i", str(path), "-map", "0:a:0", "-vn", "-sn", "-dn", "-threads", "1",
        "-t", str((count + 1) / 16000), "-ac", "1", "-ar", "16000", "-c:a", "pcm_f32le", "-f", "f32le", "pipe:1",
    ], (count + 1) * 4, 10)
    if not raw or len(raw) % 4:
        raise ValueError()
    samples = np.frombuffer(raw, dtype="<f4")
    if len(samples) > count or not np.all(np.isfinite(samples)):
        raise ValueError()
    return samples


def main():
    try:
        from faster_whisper import WhisperModel
    except ImportError:
        raise WorkerUnavailable() from None
    path, model, maximum = Path(sys.argv[1]), Path(sys.argv[2]), float(sys.argv[3])
    samples = decode_recording(path, maximum)
    voiced = speech_samples(samples)
    # CPU only, one thread/worker, fixed local files. Gemma's weights, adapter
    # and generation settings are never imported or modified by this path.
    try:
        recognizer = WhisperModel(str(model), device="cpu", compute_type="int8", cpu_threads=1,
                                  num_workers=1, local_files_only=True)
    except Exception:
        raise WorkerUnavailable() from None
    segments, _ = recognizer.transcribe(voiced, beam_size=1, best_of=1, temperature=0,
                                        condition_on_previous_text=False, vad_filter=False)
    parts = []
    for segment in segments:
        if (segment.no_speech_prob < .5 and segment.avg_logprob > -1
                and segment.compression_ratio < 2.4):
            parts.append(segment.text.strip())
        if sum(map(len, parts)) > 4000:
            raise ValueError()
    text = " ".join(part for part in parts if part)
    if not text:
        raise NoSpeech()
    result = json.dumps({"text": text, "duration_seconds": len(samples) / 16000}, ensure_ascii=True)
    if len(result) > 16384:
        raise ValueError()
    sys.stdout.write(result)


if __name__ == "__main__":
    try:
        main()
    except WorkerUnavailable:
        raise SystemExit(3)
    except NoSpeech:
        raise SystemExit(4)
    except Exception:
        # No raw audio, transcript, decoder stderr or stack trace is logged.
        raise SystemExit(2)
