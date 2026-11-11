import { sampleLevel, type EqGraph } from "./equalizer";

export const METER_WINDOW_SAMPLES = 2048;
export const EMPTY_METER_MESSAGE = "Play audio to measure input/output sample peaks.";

type TextTarget = { textContent: string | null };
export type MeterTargets = {
  labels: readonly (TextTarget | null)[];
  bars: readonly ({ style: { width: string }; dataset: { clipped?: string } } | null)[];
  alert: TextTarget | null;
};
export type MeterFrameHost = {
  now: () => number;
  request: (draw: (now: number) => void) => number;
  cancel: (frame: number) => void;
  hidden: () => boolean;
  listen: (changed: () => void) => () => void;
};

/** Clear both measurement state and its DOM before the new source is painted. */
export function resetStereoMeters(peakHold: number[], targets: MeterTargets) {
  peakHold.fill(0);
  targets.labels.forEach(label => { if (label) label.textContent = "−∞ dBFS"; });
  targets.bars.forEach(bar => { if (bar) { bar.style.width = "0%"; bar.dataset.clipped = "false"; } });
  if (targets.alert) targets.alert.textContent = EMPTY_METER_MESSAGE;
}

function browserFrames(): MeterFrameHost {
  return {
    now: () => performance.now(), request: draw => requestAnimationFrame(draw),
    cancel: frame => cancelAnimationFrame(frame), hidden: () => document.hidden,
    listen: changed => {
      document.addEventListener("visibilitychange", changed);
      return () => document.removeEventListener("visibilitychange", changed);
    },
  };
}

/** Own one source's frame callbacks; stopped callbacks cannot repaint a later source. */
export function startStereoMeterFrames({ graph, active, peakHold, targets, isCurrentPlayback, host = browserFrames() }: {
  graph: Pick<EqGraph, "inputMeters" | "outputMeters"> | null;
  active: boolean;
  peakHold: number[];
  targets: () => MeterTargets;
  isCurrentPlayback: () => boolean;
  host?: MeterFrameHost;
}) {
  let frame = 0, last = -Infinity, stopped = false;
  const samples = [0, 1, 2, 3].map(() => new Float32Array(METER_WINDOW_SAMPLES));
  const draw = (now: number) => {
    if (stopped) return;
    if (now - last >= 80) {
      last = now;
      const measuring = active && graph && !host.hidden() && isCurrentPlayback();
      if (measuring) [...graph.inputMeters, ...graph.outputMeters].forEach((meter, index) => { meter.getFloatTimeDomainData(samples[index]); });
      const current = targets();
      for (let index = 0; index < 4; index++) {
        const value = measuring ? sampleLevel(samples[index]) : sampleLevel([]);
        peakHold[index] = Math.max(peakHold[index], value.peak);
        const label = current.labels[index], bar = current.bars[index];
        if (label) label.textContent = Number.isFinite(value.peakDbfs) ? `${value.peakDbfs.toFixed(1)} dBFS` : "−∞ dBFS";
        if (bar) { bar.style.width = `${Math.min(100, Math.max(0, (value.peakDbfs + 60) / 60 * 100))}%`; bar.dataset.clipped = String(value.clipped); }
      }
      const output = sampleLevel(peakHold.slice(2));
      if (current.alert) current.alert.textContent = output.clipped ? "Output sample peak reached or exceeded 0 dBFS. Reduce trim or gain." : Number.isFinite(output.peakDbfs) ? `Observed output peak hold ${output.peakDbfs.toFixed(1)} dBFS · ${Math.max(0, output.headroomDb).toFixed(1)} dB sample headroom.` : EMPTY_METER_MESSAGE;
    }
    if (active && graph && !host.hidden()) frame = host.request(draw);
  };
  const changed = () => {
    if (stopped) return;
    host.cancel(frame);
    if (!host.hidden()) { last = -Infinity; draw(host.now()); }
  };
  const unlisten = host.listen(changed);
  draw(host.now());
  return () => { stopped = true; host.cancel(frame); unlisten(); };
}
