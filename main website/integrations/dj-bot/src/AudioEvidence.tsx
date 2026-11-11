import { AnswerText } from "./AnswerText";
import type { AudioAnalysis, AudioChannel, AudioEvidence, AudioMeasurements, AudioStereo } from "./types";

const number = (value: number | null | undefined, digits = 2) =>
  value == null || !Number.isFinite(value) ? "Unavailable" : value.toFixed(digits);

function Channel({ channel }: { channel: AudioChannel }) {
  return <div className="source-item audio-channel"><strong>{channel.label}</strong>
    <p>Sample RMS {number(channel.rms_dbfs)} dBFS · Sample peak {number(channel.sample_peak_dbfs)} dBFS · Crest {number(channel.crest_db)} dB</p>
    <p>Near full scale: {number(channel.near_full_scale_percent)}% · Below −60 dBFS: {number(channel.below_minus60_dbfs_percent)}%</p>
    <div className="audio-band-table" role="table" aria-label={`${channel.label} measured band energy`}>
      {channel.bands.map(band => <div role="row" className="audio-band-row" key={band.band_id}>
        <span role="cell"><AnswerText text={band.label} /> ({band.requested_low_hz}–{band.requested_high_hz} Hz)</span>
        <span role="cell">{band.proportion == null ? "Unavailable" : `${number(band.proportion * 100, 1)}% of measured spectrum`}</span>
        <small role="cell">Coverage: {band.coverage}{band.coverage === "partial" && band.measured_high_hz != null ? `, through ${band.measured_high_hz} Hz` : ""}</small>
      </div>)}
    </div>
  </div>;
}
function Stereo({ stereo }: { stereo: AudioStereo }) {
  return <p>{stereo.applicable
    ? `Stereo correlation ${number(stereo.correlation, 3)} · Mono average relative energy ${number(stereo.mono_sum_relative_db)} dB. Correlation/energy alone do not establish the cause.`
    : "Mono input; stereo comparison is unavailable."}</p>;
}

export function AudioMeasurementsView({ measurements }: { measurements: AudioMeasurements }) {
  const { source, method } = measurements;
  return <div className="audio-measurements">
    <p>{number(source.duration_seconds)} seconds · {source.channel_count} channel{source.channel_count === 1 ? "" : "s"} · {source.sample_rate_hz} Hz source · Nyquist {source.nyquist_hz} Hz</p>
    <p>Measured spectrum through {method.measured_frequency_max_hz} Hz. Band boundaries are project conventions; proportions are not ideal mix targets.</p>
    <p>Sample levels are not LUFS or true peaks. Near-full-scale samples are an indicator, not proof of clipping.</p>
    {measurements.channels.map(channel => <Channel channel={channel} key={channel.channel_index} />)}
    <Stereo stereo={measurements.stereo} />
    {measurements.segments.length > 0 && <details className="source-details"><summary>Timestamped measurements ({measurements.segments.length})</summary>
      {measurements.segments.map((segment, index) => <section className="source-item" key={index} aria-label={`Audio segment ${number(segment.start_seconds)} to ${number(segment.end_seconds)} seconds`}>
        <strong>{number(segment.start_seconds)}–{number(segment.end_seconds)} seconds</strong>
        <small>Spectral resolution {number(segment.frequency_resolution_hz)} Hz</small>
        {segment.channels.map(channel => <Channel channel={channel} key={channel.channel_index} />)}
        <Stereo stereo={segment.stereo} />
      </section>)}
    </details>}
    {measurements.limitations.map((limitation, index) => <p className="analysis-note" key={index}><AnswerText text={limitation} /></p>)}
    <details className="source-details"><summary>Measurement method and processing</summary>
      <p><AnswerText text={`${method.spectral_method}; ${method.window}. ${method.band_convention}`} /></p>
      <p><AnswerText text={`${method.level_method}. ${method.stereo_method}.`} /></p>
      <p>Band energy unit: {method.band_energy_unit}. Proportion denominator: {method.proportion_denominator}.</p>
      <p>Older tempo/pitch/centroid estimates use at most {method.heavy_estimate_sample_rate_hz} Hz; the channel bands above use the source rate.</p>
      <p>Decode {number(measurements.timings.decode_ms)} ms · Measurements {number(measurements.timings.measurement_ms)} ms · Estimates {number(measurements.timings.legacy_estimates_ms)} ms · Processing {number(measurements.timings.total_processing_ms)} ms</p>
    </details>
  </div>;
}
export function AudioAnalysisView({ analysis }: { analysis: AudioAnalysis }) {
  return <div className="report"><strong><AnswerText text={analysis.filename} /></strong>
    {analysis.measurements ? <AudioMeasurementsView measurements={analysis.measurements} />
      : <p>This older analysis has no channel/band evidence. Upload the clip again for current measurements.</p>}
    {analysis.created_at && <small>Measured {analysis.created_at} · Reference expires {analysis.expires_at}</small>}
    <p>Tempo and strongest pitch class are algorithmic estimates, not a confirmed tempo or musical key.</p>
    <p>Tempo estimate {analysis.metrics.bpm ?? "Unavailable"} BPM ({analysis.metrics.bpm_confidence}); strongest pitch class {analysis.metrics.key_estimate ?? "Unavailable"} ({analysis.metrics.key_confidence}).</p>
    {analysis.warnings.map((warning, index) => <p className="warning" key={index}><AnswerText text={warning} /></p>)}
  </div>;
}
export function AudioEvidenceCards({ evidence }: { evidence: AudioEvidence[] }) {
  if (!evidence.length) return null;
  return <details className="source-details audio-evidence"><summary>Measured audio evidence ({evidence.length})</summary>
    <p>Saved measurements from this accepted reply. Raw audio is not retained; an expired or revoked reference cannot be attached to a new turn.</p>
    {evidence.map(analysis => <AudioAnalysisView key={analysis.analysis_id} analysis={analysis} />)}
  </details>;
}
