import math
import os
import tempfile
import asyncio
import multiprocessing
import json
import selectors
import shutil
import signal
import subprocess
from pathlib import Path
import time
from dataclasses import dataclass

import numpy as np

from app.schemas import AudioAnalysisResponse, AudioMetrics
from app.audio_evidence_models import (
    AudioBandEnergy, AudioChannelMeasurements, AudioMeasurementMethod,
    AudioMeasurements, AudioProcessingTimings, AudioSourceInfo,
    AudioStereoMeasurements, AudioTimeSegment,
)


NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]

# Display conventions, not genre targets or perceptual/instrument categories.
# Edges partition FFT-bin centres; the final measured upper edge is inclusive.
BANDS = (
    ("subaudible_dc", "Subaudible / DC", 0.0, 20.0),
    ("sub", "Sub", 20.0, 60.0),
    ("bass", "Bass", 60.0, 250.0),
    ("mid", "Mid", 250.0, 2000.0),
    ("upper_mid", "Upper mid", 2000.0, 6000.0),
    ("treble", "Treble", 6000.0, 20000.0),
)
MEASUREMENT_LIMITATIONS = [
    "Band boundaries are project conventions, not preferred genre ratios. Energy proportions cover only the measured 0–min(20000 Hz, source Nyquist) range.",
    "Band energies are integrated Welch PSD estimates in normalized sample-amplitude squared, not instrument separation or perceptual loudness. FFT-bin centres assign energy to bands; window leakage and finite frequency resolution affect edges. Very short segments cannot resolve individual bands meaningfully; segments of fewer than four samples use a boxcar window to avoid erasing samples with a Hann endpoint.",
    "Sample RMS/peaks and crest factor are waveform indicators, not LUFS, true peaks, compression settings or performance-quality judgments. Zero-amplitude dB values use a finite -180 dBFS display floor.",
    "The mono signal is the arithmetic channel mean. Its energy relative to mean channel energy depends on this normalization: in-phase equals 0 dB, uncorrelated equal-energy channels approach -3 dB. A reduction alone does not establish a defect.",
    "Stereo correlation is zero-mean Pearson correlation and is unavailable when either channel has zero variance. Mono input has no stereo comparison.",
    "Tempo, strongest pitch class and centroid are separate heuristic mono estimates at at most 22050 Hz. Channel averaging can cancel content; centroid cannot establish excessive bass/treble, and content above that analysis Nyquist is excluded from those estimates.",
    "No transcription, exact instruments, separated kick/bass, validated key/mode, melody, vocal delivery, calibrated loudness or global musical quality is determined.",
]


@dataclass(frozen=True)
class AudioLimits:
    """A short recording boundary, not a general long-file analysis service."""
    max_bytes: int = 10 * 1024 * 1024
    max_duration_seconds: float = 60
    max_sample_rate_hz: int = 96000
    max_channels: int = 2
    analysis_sample_rate_hz: int = 22050
    timeout_seconds: float = 45

    @classmethod
    def from_settings(cls, settings):
        return cls(max_bytes=settings.max_upload_mb * 1024 * 1024,
                   max_duration_seconds=settings.audio_max_duration_seconds,
                   max_sample_rate_hz=settings.audio_max_sample_rate_hz,
                   max_channels=settings.audio_max_channels,
                   timeout_seconds=settings.audio_timeout_seconds)


def _bounded_decode(path: str, limits: AudioLimits):
    if Path(path).suffix.lower() in {".m4a", ".aac"}:
        return _bounded_phone_decode(path, limits)
    try:
        import soundfile as sf
    except ImportError as exc:
        raise RuntimeError('Audio dependencies missing. Run: pip install -e ".[audio]"') from exc
    try:
        with sf.SoundFile(path) as audio:
            sample_rate = audio.samplerate
            if sample_rate < 8000 or sample_rate > limits.max_sample_rate_hz:
                raise ValueError(f"Audio sample rate must be between 8000 and {limits.max_sample_rate_hz} Hz.")
            if audio.channels < 1 or audio.channels > limits.max_channels:
                raise ValueError(f"Audio must have at most {limits.max_channels} channels.")
            max_frames = int(sample_rate * limits.max_duration_seconds)
            if len(audio) > max_frames:
                raise ValueError(f"Audio must be at most {limits.max_duration_seconds:g} seconds long.")
            # Check metadata before allocation and actual decoded frames as well.
            # There is no audioread/ffmpeg fallback that could expand the file
            # without enforcing this boundary.
            channels = audio.read(frames=max_frames + 1, dtype="float32", always_2d=True)
            if len(channels) > max_frames:
                raise ValueError(f"Audio must be at most {limits.max_duration_seconds:g} seconds long.")
    except (ValueError, RuntimeError) as exc:
        if isinstance(exc, ValueError) and str(exc).startswith("Audio "):
            raise
        raise ValueError("Could not decode this audio file. Convert it to WAV, FLAC, OGG or a supported MP3 file.") from exc
    if channels.size == 0:
        raise ValueError("The audio file contains no samples.")
    if not np.all(np.isfinite(channels)):
        raise ValueError("The audio file contains non-finite samples.")
    # Preserve source channel evidence. Averaging first can conceal antiphase
    # audio, one-channel overload and channel-specific spectral balance.
    return channels, sample_rate


def _bounded_codec_output(command: list[str], max_bytes: int, timeout: float) -> bytes:
    """Read a codec pipe incrementally; no unrestricted communicate() allocation.

    The isolated analysis process owns the codec's process group. Cancellation
    terminates that group, and ordinary error/deadline exits reap this child.
    Never expose codec stderr, local paths or command arguments to the client.
    """
    deadline = time.monotonic() + timeout
    with subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, close_fds=True) as process:
        try:
            assert process.stdout is not None
            output = bytearray()
            with selectors.DefaultSelector() as selector:
                selector.register(process.stdout, selectors.EVENT_READ)
                while True:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        raise ValueError("Audio decoding exceeded its time limit.")
                    ready = selector.select(min(remaining, 0.1))
                    if not ready:
                        continue
                    chunk = os.read(process.stdout.fileno(), min(65536, max_bytes - len(output) + 1))
                    if not chunk:
                        break
                    output.extend(chunk)
                    if len(output) > max_bytes:
                        raise ValueError("Audio decoded output exceeds its allowed limit.")
            process.wait(timeout=max(0.001, deadline - time.monotonic()))
            if process.returncode != 0:
                raise ValueError("Could not decode this audio file.")
            return bytes(output)
        except subprocess.TimeoutExpired as exc:
            raise ValueError("Audio decoding exceeded its time limit.") from exc
        finally:
            if process.poll() is None:
                process.kill()
            process.wait()


def _bounded_phone_decode(path: str, limits: AudioLimits):
    """Accept audio-only AAC/ALAC phone files without resampling/downmixing.

    Force the expected demuxer rather than following arbitrary playlist inputs.
    MOV external references stay disabled; networking protocols are unavailable.
    Probe metadata before allocation, then independently bound decoded frames.
    """
    ffprobe, ffmpeg = shutil.which("ffprobe"), shutil.which("ffmpeg")
    if not ffprobe or not ffmpeg:
        raise ValueError("Phone audio decoding is unavailable. Convert M4A or AAC to WAV first.")
    if os.path.getsize(path) > limits.max_bytes:
        raise ValueError("Audio upload exceeds the allowed size.")
    suffix = Path(path).suffix.lower()
    input_args = ["-protocol_whitelist", "file,pipe", "-f", "mov" if suffix == ".m4a" else "aac"]
    if suffix == ".m4a":
        input_args += ["-enable_drefs", "0", "-use_absolute_path", "0"]
    try:
        encoded = _bounded_codec_output([
            ffprobe, "-v", "error", "-max_alloc", "33554432", "-probesize", str(limits.max_bytes),
            "-analyzeduration", "2000000", *input_args, "-i", path,
            "-show_entries", "stream=codec_type,codec_name,sample_rate,channels,duration:format=duration",
            "-of", "json",
        ], 128 * 1024, min(10, limits.timeout_seconds))
        metadata = json.loads(encoded)
        streams = metadata.get("streams", [])
        if len(streams) != 1 or streams[0].get("codec_type") != "audio" or streams[0].get("codec_name") not in {"aac", "alac"}:
            raise ValueError("Audio must contain one AAC or ALAC audio stream and no video.")
        stream = streams[0]
        sample_rate, channel_count = int(stream["sample_rate"]), int(stream["channels"])
        if not 8000 <= sample_rate <= limits.max_sample_rate_hz:
            raise ValueError(f"Audio sample rate must be between 8000 and {limits.max_sample_rate_hz} Hz.")
        if not 1 <= channel_count <= limits.max_channels:
            raise ValueError(f"Audio must have at most {limits.max_channels} channels.")
        duration = float(stream.get("duration", metadata.get("format", {}).get("duration", "nan")))
        if not math.isfinite(duration) or duration <= 0:
            raise ValueError("Audio must have a finite measurable duration.")
        if duration > limits.max_duration_seconds:
            raise ValueError(f"Audio must be at most {limits.max_duration_seconds:g} seconds long.")
        max_frames = int(sample_rate * limits.max_duration_seconds)
        frame_bytes = channel_count * 4
        decoded = _bounded_codec_output([
            ffmpeg, "-v", "error", "-xerror", "-nostdin", "-max_alloc", "33554432", "-probesize", str(limits.max_bytes),
            "-analyzeduration", "2000000", "-threads", "1", *input_args, "-i", path,
            "-map", "0:a:0", "-vn", "-sn", "-dn", "-threads", "1",
            "-t", str((max_frames + 1) / sample_rate), "-c:a", "pcm_f32le", "-f", "f32le", "pipe:1",
        ], (max_frames + 1) * frame_bytes, min(30, limits.timeout_seconds))
        if not decoded or len(decoded) % frame_bytes:
            raise ValueError("The audio file contains no complete samples.")
        channels = np.frombuffer(decoded, dtype="<f4").reshape(-1, channel_count)
        if len(channels) > max_frames:
            raise ValueError(f"Audio must be at most {limits.max_duration_seconds:g} seconds long.")
        if not np.all(np.isfinite(channels)):
            raise ValueError("The audio file contains non-finite samples.")
        return channels, sample_rate
    except (KeyError, TypeError, json.JSONDecodeError, OverflowError) as exc:
        raise ValueError("Could not decode this audio file.") from exc
    except ValueError as exc:
        if str(exc).startswith(("Audio ", "The audio ", "Could not decode")):
            raise
        raise ValueError("Could not decode this audio file.") from exc


def _db(value: float) -> float:
    return round(20 * math.log10(max(value, 1e-9)), 2)


def _band_models(energies: np.ndarray, sample_rate: int) -> list[AudioBandEnergy]:
    nyquist = sample_rate / 2
    denominator = float(np.sum(energies))
    result = []
    for (band_id, label, low, high), energy in zip(BANDS, energies, strict=True):
        upper = min(high, nyquist)
        available = upper > low
        result.append(AudioBandEnergy(
            band_id=band_id, label=label,
            requested_low_hz=low, requested_high_hz=high,
            measured_low_hz=low if available else None,
            measured_high_hz=upper if available else None,
            coverage=("unavailable" if not available else "full" if high <= nyquist else "partial"),
            mean_square_energy=float(energy) if available else None,
            proportion=(min(1.0, max(0.0, float(energy) / denominator)) if denominator else 0.0) if available else None,
        ))
    return result


def _channel_measurements(signal: np.ndarray, index: int, channel_count: int,
                          energies: np.ndarray, sample_rate: int) -> AudioChannelMeasurements:
    mean_square = float(np.mean(np.square(signal, dtype=np.float64)))
    rms = math.sqrt(mean_square)
    peak = float(np.max(np.abs(signal)))
    return AudioChannelMeasurements(
        channel_index=index, label="Mono" if channel_count == 1 else ("Left" if index == 0 else "Right"),
        rms_dbfs=_db(rms), sample_peak_dbfs=_db(peak),
        crest_db=max(0.0, round(20 * math.log10(peak / rms), 4)) if rms else None,
        near_full_scale_percent=float(np.mean(np.abs(signal) >= 0.999) * 100),
        below_minus60_dbfs_percent=float(np.mean(np.abs(signal) < 0.001) * 100),
        bands=_band_models(energies, sample_rate),
    )


def _stereo_measurements(channels: np.ndarray) -> AudioStereoMeasurements:
    mean_energy = float(np.mean(np.square(channels, dtype=np.float64)))
    mono = np.mean(channels, axis=1, dtype=np.float64)
    mono_energy = float(np.mean(np.square(mono)))
    correlation = None
    stereo = channels.shape[1] == 2
    if stereo and np.ptp(channels[:, 0]) > 0 and np.ptp(channels[:, 1]) > 0:
        left = channels[:, 0].astype(np.float64)
        right = channels[:, 1].astype(np.float64)
        left -= np.mean(left)
        right -= np.mean(right)
        denominator = math.sqrt(float(np.sum(left * left)) * float(np.sum(right * right)))
        if denominator:
            correlation = min(1.0, max(-1.0, float(np.sum(left * right)) / denominator))
    return AudioStereoMeasurements(
        applicable=stereo, correlation=correlation,
        mean_channel_energy=mean_energy, mono_sum_energy=mono_energy,
        mono_sum_relative_db=(round(10 * math.log10(max(mono_energy / mean_energy, 1e-18)), 4)
                              if stereo and mean_energy else None),
    )


def _segment_band_energies(channels: np.ndarray, sample_rate: int, frame_size: int) -> np.ndarray:
    """Source-rate Hann Welch density integrated by FFT-bin width.

    This delegates one-sided scaling/window normalization to SciPy's tested
    implementation. No detrending: DC/very-low energy remains measurable.
    """
    from scipy.signal import welch
    frequencies, psd = welch(channels.T.astype(np.float64), fs=sample_rate,
                            window="hann" if frame_size >= 4 else "boxcar", nperseg=frame_size,
                            noverlap=frame_size // 2, detrend=False, scaling="density",
                            return_onesided=True, average="mean", axis=-1)
    bin_width = sample_rate / frame_size
    energies = np.zeros((channels.shape[1], len(BANDS)), dtype=np.float64)
    nyquist = sample_rate / 2
    for index, (_, _, low, high) in enumerate(BANDS):
        upper = min(high, nyquist)
        if upper <= low:
            continue
        mask = (frequencies >= low) & (frequencies < upper)
        if upper == nyquist or index == len(BANDS) - 1:
            mask |= (frequencies == upper) & (frequencies >= low)
        energies[:, index] = np.sum(psd[:, mask], axis=1, dtype=np.float64) * bin_width
    return energies


def measure_audio_channels(channels: np.ndarray, sample_rate: int,
                           heavy_estimate_sample_rate: int = 22050) -> AudioMeasurements:
    """Bounded, deterministic source-channel measurements with exact timestamps.

    Caller supplies bounded decoded samples. All signal facts use the source
    sample rate; heavier legacy estimates are separate. At most 12 segments are
    retained, each normally five seconds, and summaries weight segments by
    actual sample count rather than averaging percentages.
    """
    if channels.ndim != 2 or channels.shape[1] not in (1, 2) or not len(channels):
        raise ValueError("Audio measurements require non-empty mono or stereo samples.")
    if not 8000 <= sample_rate <= 96000 or not np.all(np.isfinite(channels)):
        raise ValueError("Audio measurements require finite samples at a supported sample rate.")
    sample_count = len(channels)
    desired_frame = 2 ** math.ceil(math.log2(sample_rate * 0.25))
    frame_size = min(sample_count, desired_frame)
    segment_frames = max(5 * sample_rate, math.ceil(sample_count / 12))
    segments = []
    total_energies = np.zeros((channels.shape[1], len(BANDS)), dtype=np.float64)
    for start in range(0, sample_count, segment_frames):
        end = min(start + segment_frames, sample_count)
        samples = channels[start:end]
        current_frame = min(len(samples), desired_frame)
        energies = _segment_band_energies(samples, sample_rate, current_frame)
        total_energies += energies * (end - start) / sample_count
        segments.append(AudioTimeSegment(
            start_seconds=start / sample_rate, end_seconds=end / sample_rate,
            spectral_frame_size_samples=current_frame,
            spectral_hop_size_samples=max(1, current_frame - current_frame // 2),
            frequency_resolution_hz=sample_rate / current_frame,
            spectral_window="periodic Hann" if current_frame >= 4 else "boxcar (fewer than four samples)",
            channels=[_channel_measurements(samples[:, index], index, channels.shape[1], energies[index], sample_rate)
                      for index in range(channels.shape[1])],
            stereo=_stereo_measurements(samples),
        ))
    return AudioMeasurements(
        source=AudioSourceInfo(sample_rate_hz=sample_rate, channel_count=channels.shape[1],
                               sample_count=sample_count, duration_seconds=sample_count / sample_rate,
                               nyquist_hz=sample_rate / 2),
        method=AudioMeasurementMethod(
            spectral_method="Hann-window, 50%-overlap Welch PSD per <=5-second segment; duration-weighted segment energy summary; no detrending; FFT-bin-width integration; boxcar for fewer than four samples",
            window="periodic Hann; boxcar for fewer than four samples", frame_size_samples=frame_size,
            hop_size_samples=max(1, frame_size - frame_size // 2),
            band_convention="rorodj six-band convention v1: 0–20, 20–60, 60–250, 250–2000, 2000–6000, 6000–20000 Hz",
            measured_frequency_max_hz=min(20000, sample_rate / 2),
            heavy_estimate_sample_rate_hz=min(sample_rate, heavy_estimate_sample_rate),
            sources=["https://docs.scipy.org/doc/scipy/reference/generated/scipy.signal.welch.html",
                     "https://numpy.org/doc/stable/reference/routines.fft.html"],
        ),
        channels=[_channel_measurements(channels[:, index], index, channels.shape[1], total_energies[index], sample_rate)
                  for index in range(channels.shape[1])],
        stereo=_stereo_measurements(channels), segments=segments,
        limitations=list(MEASUREMENT_LIMITATIONS),
    )


def analyze_audio_bytes(data: bytes, filename: str, limits: AudioLimits | None = None,
                        *, temp_directory: str | None = None) -> AudioAnalysisResponse:
    processing_started = time.perf_counter()
    limits = limits or AudioLimits()
    if len(data) > limits.max_bytes:
        raise ValueError("Audio upload exceeds the allowed size.")
    try:
        import librosa
    except ImportError as exc:
        raise RuntimeError('Audio dependencies missing. Run: pip install -e ".[audio]"') from exc

    suffix = Path(filename).suffix or ".wav"
    temp_path = ""
    try:
        with tempfile.NamedTemporaryFile(suffix=suffix, delete=False, dir=temp_directory) as handle:
            handle.write(data)
            temp_path = handle.name

        decode_started = time.perf_counter()
        channels, sample_rate = _bounded_decode(temp_path, limits)
        decode_ms = (time.perf_counter() - decode_started) * 1000
        measurement_started = time.perf_counter()
        measurements = measure_audio_channels(channels, sample_rate, limits.analysis_sample_rate_hz)
        if suffix.lower() in {".m4a", ".aac"}:
            measurements.limitations.append("Phone-file measurements use decoded samples without resampling or downmixing. Lossy AAC may retain encoder delay/padding, so decoded duration can differ slightly from the container's declared duration; strict sample and duration limits still apply.")
        measurement_ms = (time.perf_counter() - measurement_started) * 1000
        estimate_started = time.perf_counter()
        signal = np.mean(channels, axis=1, dtype=np.float64)
        duration = len(signal) / sample_rate
        rms = float(np.sqrt(np.mean(np.square(signal, dtype=np.float64))))
        peak = float(np.max(np.abs(signal)))
        clipping = float(np.mean(np.abs(signal) >= 0.999) * 100)
        silence = float(np.mean(np.abs(signal) < 10 ** (-60 / 20)) * 100)

        # Retain original-rate capture metrics while bounding all heavier
        # transforms to at most 60 * 22050 analysis samples by default.
        analysis_rate = min(sample_rate, limits.analysis_sample_rate_hz)
        analysis_signal = (librosa.resample(signal, orig_sr=sample_rate, target_sr=analysis_rate)
                           if sample_rate != analysis_rate else signal)
        # Silence and less than a quarter-second provide no useful rhythmic or
        # pitch-class estimate. Do not label an all-zero chromagram as C.
        estimate_available = duration >= 0.25 and bool(np.any(analysis_signal))
        tempo, beat_frames = (librosa.beat.beat_track(y=analysis_signal, sr=analysis_rate)
                              if estimate_available else (np.array([]), np.array([])))
        bpm = float(np.asarray(tempo).reshape(-1)[0]) if np.size(tempo) else None
        beat_times = librosa.frames_to_time(np.asarray(beat_frames), sr=analysis_rate)
        beat_intervals = np.diff(beat_times)
        if duration < 12 or beat_intervals.size < 6 or not np.all(np.isfinite(beat_intervals)):
            bpm_confidence = "low" if bpm else "not_assessed"
        else:
            median_interval = float(np.median(beat_intervals))
            variability = (float(np.median(np.abs(beat_intervals - median_interval))) / median_interval
                           if median_interval > 0 else float("inf"))
            bpm_confidence = "moderate" if variability <= 0.12 else "low"

        # The default seven-octave CQT exceeds an 8 kHz source's Nyquist.
        # Bound this heuristic's octave coverage instead of rejecting an
        # otherwise valid source or fabricating higher-frequency evidence.
        chroma_octaves = min(7, max(1, int(np.floor(np.log2(
            (analysis_rate * 0.45) / librosa.note_to_hz("C1"))))))
        chroma = (librosa.feature.chroma_cqt(y=analysis_signal, sr=analysis_rate, n_octaves=chroma_octaves)
                  if estimate_available else np.array([]))
        mean_chroma = np.mean(chroma, axis=1) if chroma.size else np.array([])
        key_index = (int(np.argmax(mean_chroma)) if mean_chroma.size and np.all(np.isfinite(mean_chroma))
                     and np.any(mean_chroma > 0) else None)
        key_estimate = NOTE_NAMES[key_index] if key_index is not None else None
        if mean_chroma.size < 2 or duration < 12:
            key_confidence = "low" if key_index is not None else "not_assessed"
        else:
            strengths = np.sort(mean_chroma)
            prominence = float((strengths[-1] - strengths[-2]) / max(strengths[-1], 1e-9))
            key_confidence = "moderate" if prominence >= 0.15 else "low"

        centroid = (librosa.feature.spectral_centroid(y=analysis_signal, sr=analysis_rate)
                    if estimate_available else np.array([]))
        centroid_hz = float(np.mean(centroid)) if centroid.size else None

        metrics = AudioMetrics(
            duration_seconds=round(duration, 2),
            sample_rate_hz=int(sample_rate),
            bpm=round(bpm, 1) if bpm and np.isfinite(bpm) else None,
            key_estimate=key_estimate,
            rms_dbfs=_db(rms),
            peak_dbfs=_db(peak),
            clipping_percent=round(clipping, 3),
            silence_percent=round(silence, 2),
            spectral_centroid_hz=round(centroid_hz, 1) if centroid_hz else None,
            bpm_confidence=bpm_confidence,
            key_confidence=key_confidence,
            analysis_notes=[
                "Confidence labels are heuristic quality indicators, not calibrated probabilities.",
                "The beat tracker can choose half-time or double-time; check the beat grid against the track's phrasing.",
                "The key field is the strongest average pitch class, not a validated full key/mode estimate; relative-key ambiguity is unresolved.",
                f"Legacy CQT pitch-class estimation uses {chroma_octaves} octaves, bounded by the source Nyquist limit.",
                "Legacy RMS, peak, near-full-scale and below-threshold percentages use the arithmetic mono channel mean; inspect measurements.channels and stereo for channel-specific evidence.",
                f"Legacy tempo, pitch-class and centroid analysis uses {analysis_rate} Hz, excluding frequencies above {analysis_rate / 2:g} Hz; new band measurements retain the full source rate.",
                "RMS is a sample-level indicator, not perceptual loudness; peaks are sample peaks, not true peaks. Near-full-scale samples do not prove clipping.",
            ],
        )
        measurements.timings = AudioProcessingTimings(
            decode_ms=round(decode_ms, 3), measurement_ms=round(measurement_ms, 3),
            legacy_estimates_ms=round((time.perf_counter() - estimate_started) * 1000, 3),
            total_processing_ms=round((time.perf_counter() - processing_started) * 1000, 3),
        )
        warnings, suggestions = assess_recording(metrics)
        return AudioAnalysisResponse(
            filename=filename,
            metrics=metrics,
            warnings=warnings,
            suggestions=suggestions,
            measurements=measurements,
        )
    finally:
        if temp_path:
            os.unlink(temp_path)


def _audio_worker(connection, data, filename, limits, temp_directory):
    """Child owns decoding/CPU work and private temporary input for its lifetime."""
    try:
        # Codec children inherit this private group, so Stop cannot orphan them.
        if hasattr(os, "setsid"):
            os.setsid()
        result = analyze_audio_bytes(data, filename, limits, temp_directory=temp_directory)
        connection.send({"result": result.model_dump()})
    except (ValueError, RuntimeError) as exc:
        connection.send({"error": str(exc)})
    except Exception:
        # No traceback or decoder internals in a public response.
        connection.send({"error": "Audio analysis could not complete."})
    finally:
        connection.close()


async def analyze_audio_isolated(data: bytes, filename: str, limits: AudioLimits | None = None) -> AudioAnalysisResponse:
    """Spawn one killable worker; cancellation waits for CPU work to stop.

    The API admission permit must surround this coroutine. Do not release it
    while the worker is alive. Unlike to_thread, Stop and timeout terminate the
    analysis itself. No background job or waiting queue is created.
    """
    limits = limits or AudioLimits()
    if len(data) > limits.max_bytes:
        raise ValueError("Audio upload exceeds the allowed size.")
    context = multiprocessing.get_context("spawn")
    parent, child = context.Pipe(duplex=False)
    # Parent owns the 0700 directory so cancellation also removes a killed
    # decoder's 0600 temporary file; child finally blocks cannot run on SIGKILL.
    temp_directory = tempfile.TemporaryDirectory(prefix="rorodj-audio-")
    worker = context.Process(target=_audio_worker,
                             args=(child, data, filename, limits, temp_directory.name), daemon=True)
    try:
        worker.start()
        child.close()
        deadline = time.monotonic() + limits.timeout_seconds
        while not parent.poll():
            if not worker.is_alive():
                raise RuntimeError("Audio analysis could not complete.")
            if time.monotonic() >= deadline:
                from app.services.admission import WorkDeadlineExceeded
                raise WorkDeadlineExceeded()
            await asyncio.sleep(0.025)
        try:
            payload = parent.recv()
        except EOFError as exc:
            raise RuntimeError("Audio analysis could not complete.") from exc
        if "error" in payload:
            raise ValueError(payload["error"])
        return AudioAnalysisResponse.model_validate(payload["result"])
    finally:
        child.close()
        parent.close()
        if worker.pid is not None:
            group = None
            try:
                if hasattr(os, "killpg") and os.getpgid(worker.pid) == worker.pid:
                    group = worker.pid
                    os.killpg(worker.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            if worker.is_alive():
                worker.terminate()
            # A maximum one-second join is exceptional cleanup, not work in an
            # uncancellable CPU thread. Kill if a codec ignores SIGTERM.
            worker.join(timeout=1)
            if group is not None:
                try:
                    # Reap even a decoder that outlives its terminated parent.
                    os.killpg(group, signal.SIGKILL)
                except ProcessLookupError:
                    pass
            if worker.is_alive():
                try:
                    if hasattr(os, "killpg") and os.getpgid(worker.pid) == worker.pid:
                        os.killpg(worker.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                worker.kill()
                worker.join()
            worker.close()
        temp_directory.cleanup()


def assess_recording(metrics: AudioMetrics) -> tuple[list[str], list[str]]:
    warnings: list[str] = []
    suggestions: list[str] = []

    if metrics.clipping_percent > 0.1 or metrics.peak_dbfs > -0.3:
        warnings.append("Near-full-scale samples or peaks detected; this is an indicator, not proof of clipping or an inter-sample peak measurement.")
        suggestions.append("If flattening or distortion is unintended, compare a lower input/output level with the original at matched listening loudness; these samples alone do not establish its cause.")
    if metrics.rms_dbfs < -35:
        warnings.append("The measured mono sample RMS level is very low; intentional quietness or stereo cancellation can also cause this.")
        suggestions.append("Check channel-specific levels, stereo/mono behavior and the intended signal before changing gain. Compare any reversible gain change at matched listening loudness.")
    if metrics.sample_rate_hz < 44100:
        warnings.append("The source sample rate limits the highest measurable frequency; it does not establish a recording-quality problem.")
        suggestions.append(f"Frequency evidence is unavailable above the source Nyquist limit of {metrics.sample_rate_hz / 2:g} Hz. Upsampling cannot recover missing source content.")
    if metrics.silence_percent > 35:
        warnings.append("Many mono samples are below -60 dBFS; this sample threshold is not a count of silent musical passages.")
        suggestions.append("Inspect timestamped channel evidence for intentional gaps or cancellation before trimming regions or changing the selected input.")
    if metrics.spectral_centroid_hz and metrics.spectral_centroid_hz < 700:
        suggestions.append("The mono spectral centroid is low. The sound may seem dark, but this estimate alone cannot establish excessive bass or a need for EQ; compare source-rate bands and the recording in context.")
    elif metrics.spectral_centroid_hz and metrics.spectral_centroid_hz > 5000:
        suggestions.append("The mono spectral centroid is high. The sound may seem bright, but this estimate alone cannot identify cymbals, sibilance, distortion or noise; compare source-rate bands and listen in context.")
    if not warnings:
        suggestions.append("These sample-level checks alone do not establish whether the recording is musically usable. Judge tonal balance and intended dynamics in context.")
    suggestions.append("No ideal bass/treble ratio is prescribed. If testing EQ or dynamics, change one thing reversibly and compare at matched listening loudness.")
    return warnings, suggestions
