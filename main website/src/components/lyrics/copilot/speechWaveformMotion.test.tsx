import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SpeechWaveform } from "./SpeechWaveform";
import { advanceSpeechBars, followSpeechSpectrum, SPEECH_BAR_COUNT, SPEECH_SPECTRUM_BINS } from "./speechWaveformMotion";

function frameFixture() {
  const pending = new Map<number, (time: number) => void>();
  let id = 0;
  const request = vi.fn((callback: (time: number) => void) => {
    pending.set(++id, callback);
    return id;
  });
  const cancel = vi.fn((frame: number) => { pending.delete(frame); });
  const frame = (time: number) => {
    const callbacks = [...pending.values()];
    pending.clear();
    for (const callback of callbacks) callback(time);
  };
  return { pending, request, cancel, frame };
}

describe("speech waveform", () => {
  it("renders one decorative 30-bar ribbon and hides an inactive workspace", () => {
    const markup = renderToStaticMarkup(<SpeechWaveform phase="rest" visible={false} readSpectrum={() => false} />);
    expect(markup).toContain('data-waveform-phase="rest"');
    expect(markup).toContain('hidden=""');
    expect(markup).toContain('aria-hidden="true"');
    expect(markup.match(/class="speech-waveform-bar"/g)).toHaveLength(30);
  });

  it("maps the measured frequency spectrum to distinct symmetric bar pairs", () => {
    const spectrum = new Uint8Array(SPEECH_SPECTRUM_BINS);
    const levels = new Float32Array(SPEECH_BAR_COUNT);
    spectrum[1] = 255;
    expect(advanceSpeechBars(spectrum, levels, 34)).toBe(true);
    expect(levels[14]).toBeGreaterThan(0.5);
    expect(levels[15]).toBe(levels[14]);
    expect(levels[2]).toBe(0);
    spectrum.fill(0);
    spectrum[70] = 240;
    advanceSpeechBars(spectrum, levels, 34);
    expect(levels[1]).toBeGreaterThan(0.1);
    expect(levels[28]).toBe(levels[1]);
    expect(levels[14]).toBeLessThan(0.5);
  });

  it("settles during a genuinely silent passage and ignores out-of-band data", () => {
    const spectrum = new Uint8Array(SPEECH_SPECTRUM_BINS);
    const levels = new Float32Array(SPEECH_BAR_COUNT);
    expect(advanceSpeechBars(spectrum, levels, 34)).toBe(false);
    spectrum[255] = 255;
    expect(advanceSpeechBars(spectrum, levels, 34)).toBe(false);
    spectrum[4] = 255;
    advanceSpeechBars(spectrum, levels, 34);
    const speaking = levels[11];
    expect(speaking).toBeGreaterThan(0.3);
    spectrum.fill(0);
    advanceSpeechBars(spectrum, levels, 34);
    expect(levels[11]).toBeGreaterThan(0);
    expect(levels[11]).toBeLessThan(speaking);
    expect(advanceSpeechBars(spectrum, levels, 400)).toBe(false);
    expect([...levels]).toEqual(Array(SPEECH_BAR_COUNT).fill(0));
  });

  it("samples at a bounded rate using one frame chain and cancels stale callbacks", () => {
    const scheduler = frameFixture();
    const read = vi.fn((target: Uint8Array) => { target[1] = 255; return true; });
    const paint = vi.fn();
    const stop = followSpeechSpectrum(read, paint, scheduler);
    for (let frame = 0; frame <= 60; frame++) {
      expect(scheduler.pending.size).toBe(1);
      scheduler.frame(frame * (1000 / 60));
    }
    expect(read).toHaveBeenCalledTimes(31); // First sample at 0ms, then 30 intervals.
    expect(paint).toHaveBeenCalledTimes(31);
    expect(read.mock.calls.every(([target]) => target === read.mock.calls[0][0])).toBe(true);
    const stale = [...scheduler.pending.values()][0];
    stop();
    expect(scheduler.cancel).toHaveBeenCalledTimes(1);
    expect(scheduler.pending.size).toBe(0);
    stale(1034);
    expect(scheduler.pending.size).toBe(0);
    expect(paint).toHaveBeenCalledTimes(31);
  });

  it("does not reuse the prior spectrum when the playback clock has no data", () => {
    const scheduler = frameFixture();
    let available = true;
    const signals: boolean[] = [];
    const stop = followSpeechSpectrum(target => {
      if (available) target[1] = 255;
      return available;
    }, (_, active) => { signals.push(active); }, scheduler);
    scheduler.frame(0);
    available = false;
    scheduler.frame(450);
    expect(signals).toEqual([true, false]);
    stop();
  });
});
