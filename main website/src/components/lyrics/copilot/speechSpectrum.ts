/** A small FFT over the PCM frames already fetched for the active speech chunk. */
const size = 512;
const bins = size / 2;
const window = Float32Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (size - 1)));
const cosine = Float32Array.from({ length: bins }, (_, i) => Math.cos(-2 * Math.PI * i / size));
const sine = Float32Array.from({ length: bins }, (_, i) => Math.sin(-2 * Math.PI * i / size));
const bitReversed = Uint16Array.from({ length: size }, (_, index) => {
  let result = 0;
  for (let bit = size; bit > 1; bit >>= 1, index >>= 1) result = (result << 1) | (index & 1);
  return result;
});

function tag(view: DataView, offset: number, text: string) {
  for (let i = 0; i < 4; i++) if (view.getUint8(offset + i) !== text.charCodeAt(i)) return false;
  return true;
}

export class SpeechSpectrum {
  private real = new Float32Array(size);
  private imaginary = new Float32Array(size);

  private constructor(private samples: DataView) {}

  /** Kokoro supplies mono, 24 kHz, signed 16-bit PCM. Other formats still play normally. */
  static fromWave(buffer: ArrayBuffer): SpeechSpectrum | null {
    if (buffer.byteLength < 44) return null;
    const view = new DataView(buffer);
    if (!tag(view, 0, "RIFF") || !tag(view, 8, "WAVE")) return null;
    const length = view.getUint32(4, true) + 8;
    if (length > view.byteLength) return null;
    let pcm = false;
    for (let offset = 12; offset + 8 <= length;) {
      const count = view.getUint32(offset + 4, true);
      const start = offset + 8;
      if (start + count > length) return null;
      if (tag(view, offset, "fmt ") && count >= 16) {
        pcm = view.getUint16(start, true) === 1 &&
          view.getUint16(start + 2, true) === 1 &&
          view.getUint32(start + 4, true) === 24_000 &&
          view.getUint16(start + 12, true) === 2 &&
          view.getUint16(start + 14, true) === 16;
      }
      if (tag(view, offset, "data")) {
        return pcm && count >= 2 && count % 2 === 0
          ? new SpeechSpectrum(new DataView(buffer, start, count))
          : null;
      }
      offset = start + count + (count % 2);
    }
    return null;
  }

  read(time: number, target: Uint8Array): boolean {
    target.fill(0);
    const frame = Math.floor(time * 24_000);
    const frameCount = this.samples.byteLength / 2;
    if (!Number.isFinite(frame) || frame < 0 || frame >= frameCount) return false;
    const start = frame - bins;
    const { real, imaginary, samples } = this;
    for (let i = 0; i < size; i++) {
      const sample = start + i;
      real[bitReversed[i]] = sample >= 0 && sample < frameCount
        ? samples.getInt16(sample * 2, true) * window[i] / 32768
        : 0;
    }
    imaginary.fill(0);
    for (let span = 2; span <= size; span *= 2) {
      const half = span / 2;
      for (let start = 0; start < size; start += span) {
        for (let i = 0; i < half; i++) {
          const low = start + i;
          const high = low + half;
          const k = i * size / span;
          const r = real[high] * cosine[k] - imaginary[high] * sine[k];
          const im = real[high] * sine[k] + imaginary[high] * cosine[k];
          real[high] = real[low] - r;
          imaginary[high] = imaginary[low] - im;
          real[low] += r;
          imaginary[low] += im;
        }
      }
    }
    for (let i = 1; i < Math.min(bins, target.length); i++) {
      const decibels = 20 * Math.log10(Math.hypot(real[i], imaginary[i]) * 4 / size);
      target[i] = Math.max(0, Math.min(255, Math.round((decibels + 85) * 255 / 70)));
    }
    return true;
  }
}
