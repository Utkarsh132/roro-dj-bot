export const SPEECH_BAR_COUNT = 30;
export const SPEECH_SPECTRUM_BINS = 256;

const BANDS = [1, 2, 3, 4, 6, 8, 10, 13, 17, 22, 29, 38, 50, 66, 88, 128] as const;
const SAMPLE_INTERVAL_MS = 1000 / 30;

type FrameScheduler = {
  request(callback: (time: number) => void): number;
  cancel(id: number): void;
};

export function speechBarRest(index: number): number {
  const distance = Math.abs(index - (SPEECH_BAR_COUNT - 1) / 2) / (SPEECH_BAR_COUNT / 2);
  return 0.065 + 0.10 * (1 - distance) ** 2;
}

/** Map speech-weighted spectral bands from the center of the ribbon outward. */
export function advanceSpeechBars(spectrum: Uint8Array, levels: Float32Array, elapsedMs: number): boolean {
  const attack = 1 - Math.exp(-elapsedMs / 35);
  const release = 1 - Math.exp(-elapsedMs / 75);
  let active = false;
  for (let band = 0; band < BANDS.length - 1; band++) {
    let total = 0;
    let peak = 0;
    for (let bin = BANDS[band]; bin < BANDS[band + 1]; bin++) {
      const value = spectrum[bin] ?? 0;
      total += value;
      peak = Math.max(peak, value);
    }
    const average = total / (BANDS[band + 1] - BANDS[band]);
    const bandEnergy = (0.55 * peak + 0.45 * average) / 255;
    const audible = Math.max(0, (bandEnergy - 0.12) / 0.88);
    const taper = 1 - (0.55 * band) / (BANDS.length - 2);
    const target = audible ** 0.82 * taper;
    const center = SPEECH_BAR_COUNT / 2;
    const left = center - 1 - band;
    const current = levels[left];
    const delta = (target - current) * (target > current ? attack : release);
    const next = target === 0 && current + delta < 0.004 ? 0 : current + delta;
    levels[left] = next;
    levels[center + band] = next;
    active ||= next > 0.025;
  }
  return active;
}

/** Own one frame chain and reuse both buffers for the whole playback segment. */
export function followSpeechSpectrum(
  readSpectrum: (target: Uint8Array<ArrayBuffer>) => boolean,
  paint: (levels: Float32Array, active: boolean) => void,
  scheduler: FrameScheduler,
): () => void {
  const spectrum = new Uint8Array(SPEECH_SPECTRUM_BINS);
  const levels = new Float32Array(SPEECH_BAR_COUNT);
  let active = true;
  let lastSample: number | undefined;
  let frame = scheduler.request(tick);

  function tick(time: number) {
    if (!active) return;
    const elapsed = lastSample === undefined ? SAMPLE_INTERVAL_MS : time - lastSample;
    // A small tolerance preserves 30 Hz on 60 Hz displays with timestamp jitter.
    if (elapsed >= SAMPLE_INTERVAL_MS - 0.5) {
      lastSample = time;
      if (!readSpectrum(spectrum)) spectrum.fill(0);
      paint(levels, advanceSpeechBars(spectrum, levels, elapsed));
    }
    if (active) frame = scheduler.request(tick);
  }

  return () => {
    active = false;
    scheduler.cancel(frame);
  };
}
