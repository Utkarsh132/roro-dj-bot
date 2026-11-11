/** Eight serial peaking bands. Settings describe processing, never a listening judgement. */
export const EQ_FREQUENCIES = [60, 120, 250, 500, 1000, 2000, 4000, 8000] as const;
export const EQ_FREQUENCY_LIMITS = [[20, 84], [85, 174], [175, 349], [350, 699], [700, 1399], [1400, 2799], [2800, 5599], [5600, 20000]] as const;
export type EqBand = { type: "peaking"; frequencyHz: number; gainDb: number; q: number };
export type EqSettings = { bands: EqBand[]; bypassed: boolean; outputGainDb: number };
export type StudioLive = { gains: number[]; playing: boolean; time: number; bands?: readonly EqBand[]; bypassed?: boolean; outputGainDb?: number; volume?: number; sampleRateHz?: number };
export type EqResponsePoint = { frequencyHz: number; db: number };
export type EqPreset = { id: string; name: string; description: string; gains: readonly number[]; outputGainDb: number };
export const EQ_PRESETS: readonly EqPreset[] = [
  { id: "flat", name: "Flat", description: "All eight gains 0 dB; Q 1.1; trim 0 dB.", gains: [0, 0, 0, 0, 0, 0, 0, 0], outputGainDb: 0 },
  { id: "low-trim", name: "Low-end trim", description: "60 Hz −4 dB, 120 Hz −2 dB; other bands 0 dB; trim 0 dB.", gains: [-4, -2, 0, 0, 0, 0, 0, 0], outputGainDb: 0 },
  { id: "presence", name: "Gentle presence", description: "1 kHz +1 dB, 2 kHz +2 dB, 4 kHz +1 dB; other bands 0 dB; trim −3 dB.", gains: [0, 0, 0, 0, 1, 2, 1, 0], outputGainDb: -3 },
  { id: "soft-top", name: "Softer top", description: "4 kHz −2 dB, 8 kHz −3 dB; other bands 0 dB; trim 0 dB.", gains: [0, 0, 0, 0, 0, 0, -2, -3], outputGainDb: 0 },
];
const bounded = (value: number, fallback: number, low: number, high: number) => Number.isFinite(value) ? Math.min(high, Math.max(low, value)) : fallback;
export const dbToGain = (db: number) => 10 ** (db / 20);
export const gainToDb = (gain: number) => gain > 0 ? 20 * Math.log10(gain) : -Infinity;
export function flatEqSettings(): EqSettings { return { bands: EQ_FREQUENCIES.map(frequencyHz => ({ type: "peaking", frequencyHz, gainDb: 0, q: 1.1 })), bypassed: false, outputGainDb: 0 }; }
export function normalizeEqSettings(settings: EqSettings, sampleRate = 48000): EqSettings {
  const base = flatEqSettings();
  return { bypassed: Boolean(settings.bypassed), outputGainDb: bounded(settings.outputGainDb, 0, -24, 6),
    bands: base.bands.map((band, index) => { const supplied = settings.bands[index] ?? band; const limits = EQ_FREQUENCY_LIMITS[index]; return {
      type: "peaking", frequencyHz: bounded(supplied.frequencyHz, band.frequencyHz, limits[0], Math.min(limits[1], sampleRate * .45)),
      gainDb: bounded(supplied.gainDb, 0, -12, 12), q: bounded(supplied.q, 1.1, .2, 8),
    }; }) };
}
export function applyEqPreset(settings: EqSettings, id: string): EqSettings {
  const preset = EQ_PRESETS.find(item => item.id === id);
  if (!preset) return settings;
  return { ...flatEqSettings(), bypassed: settings.bypassed, outputGainDb: preset.outputGainDb,
    bands: EQ_FREQUENCIES.map((frequencyHz, index) => ({ type: "peaking", frequencyHz, gainDb: preset.gains[index], q: 1.1 })) };
}
export function responseFrequencies(sampleRate = 48000, count = 160): Float32Array<ArrayBuffer> {
  const highest = Math.min(20000, sampleRate * .45);
  return Float32Array.from({ length: count }, (_, i) => 20 * (highest / 20) ** (i / (count - 1)));
}
/** RBJ peaking biquad target response, used before an AudioContext exists.
 * Once playing, the UI reads native getFrequencyResponse from its actual nodes.
 */
export function predictedEqResponse(settings: EqSettings, sampleRate = 48000, frequencies = responseFrequencies(sampleRate)): EqResponsePoint[] {
  const current = normalizeEqSettings(settings, sampleRate);
  return Array.from(frequencies, frequencyHz => {
    let db = 0;
    if (!current.bypassed) for (const band of current.bands) {
      const A = 10 ** (band.gainDb / 40), w0 = 2 * Math.PI * band.frequencyHz / sampleRate, alpha = Math.sin(w0) / (2 * band.q), cos = Math.cos(w0);
      const b = [1 + alpha * A, -2 * cos, 1 - alpha * A], a = [1 + alpha / A, -2 * cos, 1 - alpha / A];
      const w = 2 * Math.PI * frequencyHz / sampleRate;
      const norm = (v: number[]) => (v[0] + v[1] * Math.cos(w) + v[2] * Math.cos(2 * w)) ** 2 + (-v[1] * Math.sin(w) - v[2] * Math.sin(2 * w)) ** 2;
      db += 10 * Math.log10(norm(b) / norm(a));
    }
    return { frequencyHz, db };
  });
}
export type SampleLevel = { peak: number; peakDbfs: number; rmsDbfs: number; clipped: boolean; headroomDb: number };
export function sampleLevel(samples: ArrayLike<number>): SampleLevel {
  let peak = 0, squares = 0;
  for (let i = 0; i < samples.length; i++) { const v = Number.isFinite(samples[i]) ? samples[i] : 0; peak = Math.max(peak, Math.abs(v)); squares += v * v; }
  const peakDbfs = gainToDb(peak);
  return { peak, peakDbfs, rmsDbfs: gainToDb(Math.sqrt(squares / (samples.length || 1))), clipped: peak >= 1, headroomDb: -peakDbfs };
}
/** Smooth from the present scheduled value; repeated gestures never stack ramps. */
export function smoothAudioParam(param: AudioParam, value: number, time: number, smooth = true): void {
  if (!smooth) { param.value = value; return; }
  if (typeof param.cancelAndHoldAtTime === "function") param.cancelAndHoldAtTime(time);
  else { const previous = param.value; param.cancelScheduledValues(time); param.setValueAtTime(previous, time); }
  param.linearRampToValueAtTime(value, time + .025);
}
export type EqGraph = {
  context: BaseAudioContext; source: AudioNode; filters: BiquadFilterNode[]; visualizer: AnalyserNode;
  inputMeters: readonly AnalyserNode[]; outputMeters: readonly AnalyserNode[];
  update(settings: EqSettings, volume: number, smooth?: boolean): EqSettings;
  response(): EqResponsePoint[]; dispose(): void;
};
/** Build once per media element. Splitters are silent meter taps, never main routing. */
export function buildEqGraph(context: BaseAudioContext, source: AudioNode, initial: EqSettings, volume = .8): EqGraph {
  const nodes: AudioNode[] = [source];
  const makeGain = () => { const node = context.createGain(); nodes.push(node); return node; };
  const dry = makeGain(), wet = makeGain(), trim = makeGain(), master = makeGain(), silentMeterSink = makeGain();
  silentMeterSink.gain.value = 0; silentMeterSink.connect(context.destination);
  const meters = (from: AudioNode): AnalyserNode[] => {
    const split = context.createChannelSplitter(2); nodes.push(split); from.connect(split);
    return [0, 1].map(channel => { const meter = context.createAnalyser(); meter.fftSize = 2048; meter.smoothingTimeConstant = 0; split.connect(meter, channel); meter.connect(silentMeterSink); nodes.push(meter); return meter; });
  };
  const inputMeters = meters(source);
  const filters = EQ_FREQUENCIES.map(() => { const node = context.createBiquadFilter(); node.type = "peaking"; node.channelCountMode = "max"; node.channelInterpretation = "speakers"; nodes.push(node); return node; });
  source.connect(dry); source.connect(filters[0]); filters.forEach((node, i) => node.connect(filters[i + 1] ?? wet));
  dry.connect(trim); wet.connect(trim); trim.connect(master);
  const outputMeters = meters(master), visualizer = context.createAnalyser(); visualizer.fftSize = 128; visualizer.smoothingTimeConstant = .8;
  master.connect(visualizer); visualizer.connect(context.destination); nodes.push(visualizer);
  let current = normalizeEqSettings(initial, context.sampleRate), disposed = false;
  const graph: EqGraph = { context, source, filters, visualizer, inputMeters, outputMeters,
    update(settings, nextVolume, smooth = true) {
      if (disposed) throw new Error("Audio graph is closed");
      current = normalizeEqSettings(settings, context.sampleRate); const time = context.currentTime;
      current.bands.forEach((band, index) => { const node = filters[index]; smoothAudioParam(node.frequency, band.frequencyHz, time, smooth); smoothAudioParam(node.Q, band.q, time, smooth); smoothAudioParam(node.gain, band.gainDb, time, smooth); });
      // Linear dry/wet fade keeps a flat signal at the same level during bypass.
      smoothAudioParam(dry.gain, current.bypassed ? 1 : 0, time, smooth); smoothAudioParam(wet.gain, current.bypassed ? 0 : 1, time, smooth);
      smoothAudioParam(trim.gain, dbToGain(current.outputGainDb), time, smooth); smoothAudioParam(master.gain, bounded(nextVolume, .8, 0, 1), time, smooth);
      return current;
    },
    response() {
      const frequencies = responseFrequencies(context.sampleRate), combined = new Float32Array(frequencies.length).fill(1), magnitude = new Float32Array(frequencies.length), phase = new Float32Array(frequencies.length);
      if (!current.bypassed) for (const node of filters) { node.getFrequencyResponse(frequencies, magnitude, phase); for (let i = 0; i < magnitude.length; i++) combined[i] *= magnitude[i]; }
      return Array.from(frequencies, (frequencyHz, i) => ({ frequencyHz, db: gainToDb(combined[i]) }));
    },
    dispose() { if (disposed) return; disposed = true; for (const node of nodes) node.disconnect(); },
  };
  graph.update(initial, volume, false); return graph;
}
