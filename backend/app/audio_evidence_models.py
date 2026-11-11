"""Typed source-rate DSP evidence; these measurements do not identify instruments.

Band boundaries are a project display convention. ``mean_square_energy`` is
integrated, windowed PSD in normalized sample-amplitude squared; proportions
cover only 0..min(20 kHz, source Nyquist), not a preferred musical balance.
"""
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class FiniteAudioModel(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class AudioSourceInfo(FiniteAudioModel):
    sample_rate_hz: int = Field(ge=8000, le=96000)
    channel_count: int = Field(ge=1, le=2)
    sample_count: int = Field(gt=0)
    duration_seconds: float = Field(gt=0)
    nyquist_hz: float = Field(gt=0)


class AudioMeasurementMethod(FiniteAudioModel):
    spectral_method: str
    window: str
    frame_size_samples: int = Field(gt=0)
    hop_size_samples: int = Field(gt=0)
    band_convention: str
    measured_frequency_max_hz: float = Field(gt=0)
    band_energy_unit: str = "normalized sample-amplitude squared"
    proportion_denominator: str = "sum of measured bands from 0 Hz to min(20000 Hz, source Nyquist)"
    level_method: str = "20*log10(sample RMS or absolute sample peak); full scale = amplitude 1; silence floor -180 dBFS"
    stereo_method: str = "zero-mean Pearson correlation; mono = arithmetic mean of source channels"
    heavy_estimate_sample_rate_hz: int = Field(gt=0)
    sources: list[str] = Field(default_factory=list)


class AudioBandEnergy(FiniteAudioModel):
    band_id: Literal["subaudible_dc", "sub", "bass", "mid", "upper_mid", "treble"]
    label: str
    requested_low_hz: float = Field(ge=0)
    requested_high_hz: float = Field(gt=0)
    measured_low_hz: float | None = Field(default=None, ge=0)
    measured_high_hz: float | None = Field(default=None, gt=0)
    coverage: Literal["full", "partial", "unavailable"]
    mean_square_energy: float | None = Field(default=None, ge=0)
    proportion: float | None = Field(default=None, ge=0, le=1)


class AudioChannelMeasurements(FiniteAudioModel):
    channel_index: int = Field(ge=0, le=1)
    label: str
    rms_dbfs: float
    sample_peak_dbfs: float
    crest_db: float | None = Field(default=None, ge=0)
    near_full_scale_percent: float = Field(ge=0, le=100)
    below_minus60_dbfs_percent: float = Field(ge=0, le=100)
    bands: list[AudioBandEnergy]


class AudioStereoMeasurements(FiniteAudioModel):
    applicable: bool
    correlation: float | None = Field(default=None, ge=-1, le=1)
    mean_channel_energy: float = Field(ge=0)
    mono_sum_energy: float = Field(ge=0)
    mono_sum_relative_db: float | None = None


class AudioTimeSegment(FiniteAudioModel):
    start_seconds: float = Field(ge=0)
    end_seconds: float = Field(gt=0)
    spectral_frame_size_samples: int = Field(gt=0)
    spectral_hop_size_samples: int = Field(gt=0)
    frequency_resolution_hz: float = Field(gt=0)
    spectral_window: str = "periodic Hann"
    channels: list[AudioChannelMeasurements]
    stereo: AudioStereoMeasurements


class AudioProcessingTimings(FiniteAudioModel):
    decode_ms: float = Field(default=0, ge=0)
    measurement_ms: float = Field(default=0, ge=0)
    legacy_estimates_ms: float = Field(default=0, ge=0)
    total_processing_ms: float = Field(default=0, ge=0)


class AudioMeasurements(FiniteAudioModel):
    analysis_version: Literal["dsp-bands-v1"] = "dsp-bands-v1"
    source: AudioSourceInfo
    method: AudioMeasurementMethod
    channels: list[AudioChannelMeasurements]
    stereo: AudioStereoMeasurements
    segments: list[AudioTimeSegment] = Field(max_length=12)
    timings: AudioProcessingTimings = Field(default_factory=AudioProcessingTimings)
    limitations: list[str] = Field(default_factory=list)
