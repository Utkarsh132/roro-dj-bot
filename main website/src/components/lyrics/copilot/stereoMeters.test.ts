import { describe, expect, it, vi } from "vitest";
import * as website from "./stereoMeters";
import * as standalone from "../../../../../frontend/src/stereoMeters";
import * as embedded from "../../../../integrations/dj-bot/src/stereoMeters";

function fixture(module: typeof website) {
  let now = 100, nextFrame = 0, hidden = false, level = .2, currentPlayback = true;
  const pending = new Map<number, (now: number) => void>();
  const listeners = new Set<() => void>();
  const targets = {
    labels: Array.from({ length: 4 }, () => ({ textContent: "stale" as string | null })),
    bars: Array.from({ length: 4 }, () => ({ style: { width: "100%" }, dataset: { clipped: "true" } })),
    alert: { textContent: "stale" as string | null },
  };
  const read = vi.fn((samples: Float32Array) => { samples.fill(level); });
  const meter = { getFloatTimeDomainData: read } as unknown as AnalyserNode;
  const graph = { inputMeters: [meter, meter] as [AnalyserNode, AnalyserNode], outputMeters: [meter, meter] as [AnalyserNode, AnalyserNode] };
  const peakHold = [0, 0, 0, 0];
  const host: website.MeterFrameHost = {
    now: () => now,
    request: draw => { const id = ++nextFrame; pending.set(id, draw); return id; },
    cancel: id => { pending.delete(id); },
    hidden: () => hidden,
    listen: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
  return {
    targets, peakHold, graph, pending, listeners, read,
    start: (active = true) => module.startStereoMeterFrames({ graph, active, peakHold, targets: () => targets, isCurrentPlayback: () => currentPlayback, host }),
    reset: () => module.resetStereoMeters(peakHold, targets),
    level: (value: number) => { level = value; },
    currentPlayback: (value: boolean) => { currentPlayback = value; },
    visibility: (value: boolean) => { hidden = value; [...listeners].forEach(listener => listener()); },
    tick: () => {
      now += 80;
      const callbacks = [...pending.values()]; pending.clear();
      callbacks.forEach(callback => callback(now));
    },
  };
}

for (const [name, module] of [["website", website], ["standalone", standalone], ["embedded", embedded]] as const) {
  describe(`${name} source-scoped stereo meters`, () => {
    it("clears old current readings, clipping and peak/headroom before the replacement plays", () => {
      const f = fixture(module);
      const stopOld = f.start();
      expect(f.targets.alert.textContent).toContain("-14.0 dBFS");
      expect(f.targets.alert.textContent).toContain("14.0 dB sample headroom");
      stopOld(); f.reset();
      expect(f.peakHold).toEqual([0, 0, 0, 0]);
      expect(f.targets.labels.map(label => label.textContent)).toEqual(Array(4).fill("−∞ dBFS"));
      expect(f.targets.bars.map(bar => bar.style.width)).toEqual(Array(4).fill("0%"));
      expect(f.targets.bars.map(bar => bar.dataset.clipped)).toEqual(Array(4).fill("false"));
      expect(f.targets.alert.textContent).toBe(module.EMPTY_METER_MESSAGE);
      const stopNew = f.start(false);
      expect(f.targets.alert.textContent).toBe(module.EMPTY_METER_MESSAGE);
      expect(f.pending.size).toBe(0); stopNew();
    });

    it("ignores a captured old animation callback even after the next source has reset", () => {
      const f = fixture(module), stopOld = f.start();
      const staleFrame = [...f.pending.values()][0];
      stopOld(); f.reset();
      const stopNew = f.start(false);
      f.level(1.2); staleFrame(200);
      expect(f.peakHold).toEqual([0, 0, 0, 0]);
      expect(f.targets.alert.textContent).toBe(module.EMPTY_METER_MESSAGE);
      expect(f.pending.size).toBe(0); stopNew();
    });

    it("does not sample the previous analyser buffer while the new source is not ready", () => {
      const f = fixture(module);
      f.currentPlayback(false); f.reset();
      const stop = f.start();
      expect(f.read).not.toHaveBeenCalled();
      expect(f.targets.alert.textContent).toBe(module.EMPTY_METER_MESSAGE);
      f.tick(); expect(f.read).not.toHaveBeenCalled();
      f.level(.05); f.currentPlayback(true); f.tick();
      expect(f.read).toHaveBeenCalledTimes(4);
      expect(f.targets.alert.textContent).toContain("-26.0 dBFS");
      expect(f.targets.alert.textContent).toContain("26.0 dB sample headroom"); stop();
    });

    it("retains the same source's peak hold across pause and resume", () => {
      const f = fixture(module), stop = f.start(); stop();
      const stopPaused = f.start(false);
      expect(f.targets.labels[0].textContent).toBe("−∞ dBFS");
      expect(f.targets.alert.textContent).toContain("-14.0 dBFS"); stopPaused();
      f.level(.05); const stopResumed = f.start();
      expect(f.targets.labels[0].textContent).toBe("-26.0 dBFS");
      expect(f.targets.alert.textContent).toContain("-14.0 dBFS"); stopResumed();
    });

    it("starts a lower replacement peak without inheriting an old clipping warning", () => {
      const f = fixture(module); f.level(1.2);
      const stopOld = f.start();
      expect(f.targets.alert.textContent).toContain("reached or exceeded 0 dBFS");
      stopOld(); f.reset(); f.level(.05);
      const stopNew = f.start();
      expect(f.targets.alert.textContent).toContain("-26.0 dBFS");
      expect(f.targets.bars.every(bar => bar.dataset.clipped === "false")).toBe(true); stopNew();
    });

    it("suspends hidden frames and removes its own listener and pending callback on cleanup", () => {
      const f = fixture(module), stop = f.start();
      expect(f.pending.size).toBe(1); expect(f.listeners.size).toBe(1);
      f.visibility(true); expect(f.pending.size).toBe(0);
      f.level(.05); f.visibility(false);
      expect(f.pending.size).toBe(1);
      expect(f.targets.labels[0].textContent).toBe("-26.0 dBFS");
      stop(); stop();
      expect(f.pending.size).toBe(0); expect(f.listeners.size).toBe(0);
    });
  });
}
