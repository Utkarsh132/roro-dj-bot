export type TurnInstruction = { id: string; text: string };

export type ComponentContribution = { component_id: string; version: string; role: string; evidence_ids: string[] };

export type CreativeRole = "dj" | "singer" | "producer" | "musician" | "general";
export type JSONValue = string | number | boolean | null | JSONValue[] | { [key: string]: JSONValue };
export type TheoryResult = {
  id: string;
  operation: "chord_tones" | "scale_notes" | "chord_membership" | "duration";
  inputs: Record<string, JSONValue>;
  output: Record<string, JSONValue>;
  units: Record<string, string>;
  assumptions: string[];
  supported_scope: string;
  tool_version: string;
  status: "success" | "unsupported" | "clarification_needed";
  display: string;
  clarification?: string | null;
};
export type SourceCitation = {
  title: string;
  url?: string | null;
  kind?: "web" | "knowledge";
  marker?: string | null;
  publisher?: string | null;
  published_at?: string | null;
  publication_date_source?: string | null;
  retrieved_at?: string | null;
  verification_status?: string | null;
  source_excerpt?: string | null;
  provider?: string | null;
  source_kind?: string | null;
  search_excerpt?: string | null;
  page_excerpt?: string | null;
  page_status?: string | null;
  page_checked_at?: string | null;
  search_retrieved_at?: string | null;
  modified_at?: string | null;
  modification_date_source?: string | null;
  event_at?: string | null;
  event_date_source?: string | null;
};

export type Message = {
  speech_reference?: { session_id: string; client_turn_id?: string; message_id?: number };
  id: string;
  author: "user" | "assistant";
  content: string;
  sources?: SourceCitation[];
  tool_evidence?: TheoryResult[];
  audio_evidence?: AudioEvidence[];
  components?: ComponentContribution[];
};

export type ChatResponse = {
  original_request?: string;
  instructions?: TurnInstruction[];
  session_id: string;
  reply: string;
  role: CreativeRole;
  provider: string;
  profile: {
    role: CreativeRole;
    genres: string[];
    goals: string[];
    preferences: Record<string, string>;
    guided_state?: { active_task: string | null; pending_question: string | null; answered_questions: string[]; deferred_questions: string[]; facts: Record<string, string>; lyric_permission: boolean };
  };
  suggested_actions: string[];
  sources?: SourceCitation[];
  tool_evidence?: TheoryResult[];
  audio_evidence?: AudioEvidence[];
  components?: ComponentContribution[];
  performance?: Record<string, number>;
  retrieval?: { provider: string; attempted: boolean; status: string; cache_status: string; result_count: number; verified_count: number; used_source_count: number; failure_category?: string | null } | null;
  quality?: { status: "accepted" | "corrected" | "unchecked" | "fallback"; retry_count: number; continuation_count?: number; rule_ids: string[]; advisory_ids: string[]; retry_reason_ids: string[]; buffered: boolean; request_id?: string };
};

export type StudioContext = {
  filename: string;
  metrics: AudioAnalysis["metrics"] | null;
  eq_db: Record<string, number>;
  eq_filter_type?: "peaking" | "lowshelf" | "highshelf" | null;
  eq_q?: number | null;
  eq_bands?: { frequency_hz: number; gain_db: number; q: number; type: "peaking" }[] | null;
  eq_bypassed?: boolean | null;
  output_gain_db?: number | null;
  playback_volume?: number | null;
  eq_sample_rate_hz?: number | null;
  playing: boolean;
  position_seconds: number;
};

export type AudioAnalysis = {
  analysis_id?: string;
  analysis_version?: string;
  created_at?: string;
  expires_at?: string;
  status?: "succeeded";
  provider?: string;
  measurements?: AudioMeasurements;
  filename: string;
  metrics: {
    duration_seconds: number;
    sample_rate_hz: number;
    bpm: number | null;
    key_estimate: string | null;
    rms_dbfs: number;
    peak_dbfs: number;
    clipping_percent: number;
    silence_percent: number;
    spectral_centroid_hz: number | null;
    bpm_confidence: "low" | "moderate" | "not_assessed";
    key_confidence: "low" | "moderate" | "not_assessed";
    analysis_notes: string[];
  };
  warnings: string[];
  suggestions: string[];
};

export type AudioEvidence = AudioAnalysis & {
  analysis_id: string;
  filename: string;
  asset_sha256: string;
  created_at: string;
  expires_at: string;
  analysis_version: string;
  measurements: AudioMeasurements;
  limitations: string[];
};

export type AudioBand = {
  band_id: string; label: string; requested_low_hz: number; requested_high_hz: number;
  measured_low_hz: number | null; measured_high_hz: number | null;
  coverage: "full" | "partial" | "unavailable";
  mean_square_energy: number | null; proportion: number | null;
};
export type AudioChannel = {
  channel_index: number; label: string; rms_dbfs: number; sample_peak_dbfs: number;
  crest_db: number | null; near_full_scale_percent: number; below_minus60_dbfs_percent: number; bands: AudioBand[];
};
export type AudioStereo = {
  applicable: boolean; correlation: number | null; mean_channel_energy: number;
  mono_sum_energy: number; mono_sum_relative_db: number | null;
};
export type AudioSegment = {
  start_seconds: number; end_seconds: number; spectral_frame_size_samples: number;
  spectral_hop_size_samples: number; frequency_resolution_hz: number;
  channels: AudioChannel[]; stereo: AudioStereo;
};
export type AudioMeasurements = {
  analysis_version: string;
  source: { sample_rate_hz: number; channel_count: number; sample_count: number; duration_seconds: number; nyquist_hz: number };
  method: { spectral_method: string; window: string; frame_size_samples: number; hop_size_samples: number;
    band_convention: string; measured_frequency_max_hz: number; band_energy_unit: string;
    proportion_denominator: string; level_method: string; stereo_method: string;
    heavy_estimate_sample_rate_hz: number; sources: string[] };
  channels: AudioChannel[]; stereo: AudioStereo; segments: AudioSegment[];
  timings: { decode_ms: number; measurement_ms: number; legacy_estimates_ms: number; total_processing_ms: number };
  limitations: string[];
};
