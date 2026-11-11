"""Measurement correctness with original, deterministic synthetic waveforms.

These establish numerical scope, not a music-expert assessment or a preferred
mix balance. No real/private recording is copied into tests or training.
"""
import io
import json
import math

import numpy as np
import pytest

from app.audio_evidence_models import AudioMeasurements
from app.services.audio import AudioLimits, _bounded_decode, analyze_audio_bytes, measure_audio_channels


def tone(frequency=1000, amplitude=0.5, rate=48000, seconds=1, phase=0):
    return amplitude * np.sin(2 * np.pi * frequency * np.arange(round(rate * seconds)) / rate + phase)


def mono(samples):
    return np.asarray(samples).reshape(-1, 1)


def band(channel, band_id):
    return next(item for item in channel.bands if item.band_id == band_id)


def encode_float_wav(samples, rate):
    import soundfile as sf
    stream = io.BytesIO()
    sf.write(stream, samples, rate, format="WAV", subtype="FLOAT")
    return stream.getvalue()


@pytest.mark.parametrize("frequency,expected", [
    (5, "subaudible_dc"), (40, "sub"), (100, "bass"),
    (1000, "mid"), (3500, "upper_mid"), (15000, "treble"),
])
def test_source_rate_tone_energy_recovered_in_documented_band(frequency, expected):
    measured = measure_audio_channels(mono(tone(frequency, seconds=2)), 48000)
    channel = measured.channels[0]
    assert band(channel, expected).proportion > 0.97
    assert sum(item.mean_square_energy for item in channel.bands) == pytest.approx(0.5 ** 2 / 2, rel=0.03)
    assert sum(item.proportion for item in channel.bands) == pytest.approx(1)
    assert measured.method.heavy_estimate_sample_rate_hz == 22050
    assert measured.source.nyquist_hz == 24000


@pytest.mark.parametrize("rate,coverage,high", [
    (8000, "unavailable", None), (12000, "unavailable", None),
    (16000, "partial", 8000), (22050, "partial", 11025),
    (44100, "full", 20000), (48000, "full", 20000), (96000, "full", 20000),
])
def test_band_coverage_respects_source_nyquist(rate, coverage, high):
    measured = measure_audio_channels(mono(tone(rate=rate)), rate)
    treble = band(measured.channels[0], "treble")
    assert treble.requested_low_hz == 6000
    assert treble.requested_high_hz == 20000
    assert treble.coverage == coverage
    assert treble.measured_high_hz == high
    if coverage == "unavailable":
        assert treble.measured_low_hz is None
        assert treble.mean_square_energy is None
        assert treble.proportion is None
    assert measured.method.measured_frequency_max_hz == min(20000, rate / 2)


def test_sample_amplitude_difference_and_crest_are_not_loudness_claims():
    left = tone(amplitude=0.5)
    right = tone(amplitude=0.25)
    measured = measure_audio_channels(np.column_stack([left, right]), 48000)
    a, b = measured.channels
    assert a.label == "Left" and b.label == "Right"
    assert a.sample_peak_dbfs - b.sample_peak_dbfs == pytest.approx(6.02, abs=0.01)
    assert a.rms_dbfs - b.rms_dbfs == pytest.approx(6.02, abs=0.01)
    assert a.crest_db == pytest.approx(3.0103, abs=0.001)
    assert band(a, "mid").mean_square_energy / band(b, "mid").mean_square_energy == pytest.approx(4)
    assert "not LUFS" in " ".join(measured.limitations)


@pytest.mark.parametrize("phase,expected_correlation,relative_db", [
    (0, 1, 0), (math.pi, -1, -180), (math.pi / 2, 0, -3.0103),
])
def test_controlled_stereo_phase_preserves_channels_and_normalized_mono_energy(phase, expected_correlation, relative_db):
    left = tone()
    right = tone(phase=phase)
    measured = measure_audio_channels(np.column_stack([left, right]), 48000)
    assert measured.stereo.applicable
    assert measured.stereo.correlation == pytest.approx(expected_correlation, abs=1e-8)
    assert measured.stereo.mono_sum_relative_db == pytest.approx(relative_db, abs=0.001)
    assert measured.stereo.mean_channel_energy == pytest.approx(0.125)
    assert band(measured.channels[0], "mid").proportion > 0.99
    assert band(measured.channels[1], "mid").proportion > 0.99


def test_exact_antiphase_has_zero_mono_energy_without_losing_channel_levels():
    left = tone()
    measured = measure_audio_channels(np.column_stack([left, -left]), 48000)
    assert measured.stereo.mono_sum_energy == 0
    assert measured.stereo.mono_sum_relative_db == -180
    assert all(channel.rms_dbfs == pytest.approx(-9.03, abs=0.01) for channel in measured.channels)


@pytest.mark.parametrize("channels", [1, 2])
def test_silence_is_finite_with_undefined_crest_correlation_and_zero_energy(channels):
    measured = measure_audio_channels(np.zeros((48000, channels)), 48000)
    assert measured.stereo.applicable == (channels == 2)
    assert measured.stereo.correlation is None
    assert measured.stereo.mono_sum_relative_db is None
    assert measured.stereo.mean_channel_energy == measured.stereo.mono_sum_energy == 0
    for channel in measured.channels:
        assert channel.rms_dbfs == channel.sample_peak_dbfs == -180
        assert channel.crest_db is None
        assert channel.below_minus60_dbfs_percent == 100
        assert all(item.mean_square_energy == item.proportion == 0 for item in channel.bands)
    # The actual serialization must reject infinity/NaN, not only a string scan.
    json.dumps(measured.model_dump(), allow_nan=False)
    assert AudioMeasurements.model_validate(measured.model_dump()) == measured


def test_constant_or_silent_channel_has_no_fabricated_correlation():
    measured = measure_audio_channels(np.column_stack([np.ones(48000) * 0.2, tone()]), 48000)
    assert measured.stereo.correlation is None
    assert band(measured.channels[0], "subaudible_dc").proportion == pytest.approx(1)


def test_clipped_samples_are_measured_as_near_full_scale_indicator():
    clipped = np.clip(tone(amplitude=3), -1, 1)
    measured = measure_audio_channels(mono(clipped), 48000)
    channel = measured.channels[0]
    assert channel.sample_peak_dbfs == 0
    assert channel.near_full_scale_percent > 70
    assert channel.crest_db < 2
    assert "not LUFS, true peaks, compression settings" in " ".join(measured.limitations)


def test_sample_threshold_is_not_a_silent_region_detector():
    # A periodic tone's zero crossings count below the sample threshold even
    # though there is no silent musical passage in this continuous recording.
    measured = measure_audio_channels(mono(tone()), 48000)
    assert measured.channels[0].below_minus60_dbfs_percent > 0
    assert measured.channels[0].below_minus60_dbfs_percent < 10


def test_segments_reveal_time_change_and_weight_energy_by_actual_duration():
    samples = np.concatenate([tone(100, seconds=5), tone(15000, amplitude=0.25, seconds=1.125)])
    measured = measure_audio_channels(mono(samples), 48000)
    assert [(item.start_seconds, item.end_seconds) for item in measured.segments] == [(0, 5), (5, 6.125)]
    first, second = measured.segments
    assert band(first.channels[0], "bass").proportion > 0.99
    assert band(second.channels[0], "treble").proportion > 0.99
    expected_bass = band(first.channels[0], "bass").mean_square_energy * 5 / 6.125
    expected_treble = band(second.channels[0], "treble").mean_square_energy * 1.125 / 6.125
    assert band(measured.channels[0], "bass").mean_square_energy == pytest.approx(expected_bass, abs=1e-7)
    assert band(measured.channels[0], "treble").mean_square_energy == pytest.approx(expected_treble, abs=1e-7)
    assert measured.source.sample_count == len(samples)
    assert measured.source.duration_seconds == 6.125


@pytest.mark.parametrize("sample_count", [1, 2, 7, 160, 48000 * 60])
def test_short_and_max_duration_sources_have_exact_bounded_segments(sample_count):
    measured = measure_audio_channels(np.zeros((sample_count, 1)), 48000)
    assert 1 <= len(measured.segments) <= 12
    assert measured.source.duration_seconds == sample_count / 48000
    assert measured.segments[-1].end_seconds == sample_count / 48000
    assert measured.segments[0].spectral_frame_size_samples <= sample_count
    assert measured.segments[0].frequency_resolution_hz == 48000 / measured.segments[0].spectral_frame_size_samples
    json.dumps(measured.model_dump(), allow_nan=False)


def test_float_wav_decode_retains_source_channel_evidence(tmp_path):
    left = tone(rate=22050)
    samples = np.column_stack([left, -left])
    path = tmp_path / "antiphase.wav"
    path.write_bytes(encode_float_wav(samples, 22050))
    channels, rate = _bounded_decode(str(path), AudioLimits())
    assert rate == 22050 and channels.shape == samples.shape
    assert np.max(np.abs(channels[:, 0])) > 0.49
    assert np.max(np.abs(np.mean(channels, axis=1))) == 0


def test_two_sample_impulse_is_not_erased_by_a_zero_hann_endpoint():
    measured = measure_audio_channels(mono([1.0, 0.0]), 48000)
    assert measured.segments[0].spectral_window.startswith("boxcar")
    # Nyquist energy above the declared 20 kHz range is excluded honestly;
    # the measured DC component is still present, not a false silent spectrum.
    assert band(measured.channels[0], "subaudible_dc").mean_square_energy == pytest.approx(0.25)
    assert measured.channels[0].sample_peak_dbfs == 0


def test_nonfinite_float_container_is_rejected_before_measurement(tmp_path):
    path = tmp_path / "not-finite.wav"
    samples = np.zeros((100, 2))
    samples[10, 0] = np.inf
    path.write_bytes(encode_float_wav(samples, 48000))
    with pytest.raises(ValueError, match="non-finite"):
        _bounded_decode(str(path), AudioLimits())


def test_full_analysis_exposes_source_treble_and_stage_timings():
    samples = mono(tone(15000, seconds=1.25))
    result = analyze_audio_bytes(encode_float_wav(samples, 48000), "synthetic-treble.wav")
    assert result.measurements is not None
    measured = result.measurements
    assert band(measured.channels[0], "treble").proportion > 0.99
    assert measured.source.sample_rate_hz == 48000
    assert measured.method.heavy_estimate_sample_rate_hz == 22050
    assert measured.source.duration_seconds == 1.25
    assert all(value >= 0 for value in measured.timings.model_dump().values())
    assert measured.timings.total_processing_ms >= sum((measured.timings.decode_ms, measured.timings.measurement_ms,
                                                       measured.timings.legacy_estimates_ms)) - 0.01
    assert "11025 Hz" in " ".join(result.metrics.analysis_notes)
    json.dumps(result.model_dump(), allow_nan=False)


def test_silence_full_analysis_does_not_invent_pitch_class_or_bpm():
    result = analyze_audio_bytes(encode_float_wav(np.zeros((48000, 2)), 48000), "synthetic-silence.wav")
    assert result.metrics.key_estimate is None
    assert result.metrics.key_confidence == "not_assessed"
    assert result.metrics.bpm is None
    assert result.metrics.bpm_confidence == "not_assessed"
    assert result.measurements.stereo.correlation is None


def test_invalid_measurement_arrays_and_rates_fail_honestly():
    for samples, rate in [(np.zeros((0, 1)), 48000), (np.zeros((10, 3)), 48000),
                          (np.zeros((10, 1)), 4000), (np.array([[float("nan")]]), 48000)]:
        with pytest.raises(ValueError, match="Audio measurements"):
            measure_audio_channels(samples, rate)


def test_eight_khz_source_keeps_valid_measurements_when_cqt_default_exceeds_nyquist():
    import io
    import soundfile as sf
    from app.services.audio import analyze_audio_bytes
    rate=8000
    samples=.2*np.sin(2*np.pi*100*np.arange(rate*2)/rate)
    encoded=io.BytesIO();sf.write(encoded,samples,rate,format='WAV')
    result=analyze_audio_bytes(encoded.getvalue(),'synthetic-8khz.wav')
    assert result.measurements.source.sample_rate_hz==rate
    assert result.measurements.source.duration_seconds==2
    assert result.measurements.channels[0].bands[-1].coverage=='unavailable'
    assert any('6 octaves' in note for note in result.metrics.analysis_notes)
