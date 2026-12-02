import { useEffect, useRef, type CSSProperties } from "react";
import { followSpeechSpectrum, speechBarRest, SPEECH_BAR_COUNT } from "./speechWaveformMotion";
import "./SpeechWaveform.css";

const RESTING_BARS = Array.from({ length: SPEECH_BAR_COUNT }, (_, index) => speechBarRest(index));

export function SpeechWaveform({ phase, readSpectrum, visible }: {
  phase: "rest" | "preparing" | "playing";
  readSpectrum: (target: Uint8Array<ArrayBuffer>) => boolean;
  visible: boolean;
}) {
  const ribbonRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const ribbon = ribbonRef.current;
    if (!ribbon || phase !== "playing" || !visible) return;
    const bars = Array.from(ribbon.querySelectorAll<HTMLElement>(".speech-waveform-bar"));
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    let stopFrames: (() => void) | undefined;

    const reset = () => {
      stopFrames?.();
      stopFrames = undefined;
      delete ribbon.dataset.waveformSignal;
      for (const bar of bars) bar.style.removeProperty("--speech-height");
    };

    const updateMotion = () => {
      if (document.hidden || preference.matches) {
        reset();
        return;
      }
      if (stopFrames) return;
      const painted = new Float32Array(bars.length);
      stopFrames = followSpeechSpectrum(readSpectrum, (levels, active) => {
        const signal = active ? "active" : "quiet";
        if (ribbon.dataset.waveformSignal !== signal) ribbon.dataset.waveformSignal = signal;
        for (let index = 0; index < bars.length; index++) {
          const level = levels[index];
          if (level === painted[index] || (level > 0 && Math.abs(level - painted[index]) < 0.008)) continue;
          painted[index] = level;
          if (level === 0) bars[index].style.removeProperty("--speech-height");
          else {
            const rest = RESTING_BARS[index];
            bars[index].style.setProperty("--speech-height", (rest + (1 - rest) * level).toFixed(3));
          }
        }
      }, { request: callback => window.requestAnimationFrame(callback), cancel: id => window.cancelAnimationFrame(id) });
    };

    updateMotion();
    preference.addEventListener("change", updateMotion);
    document.addEventListener("visibilitychange", updateMotion);
    return () => {
      preference.removeEventListener("change", updateMotion);
      document.removeEventListener("visibilitychange", updateMotion);
      reset();
    };
  }, [phase, readSpectrum, visible]);

  return <div className="speech-waveform" data-waveform-phase={phase} hidden={!visible} aria-hidden="true">
    <div className="speech-waveform-ribbon" ref={ribbonRef}>
      {RESTING_BARS.map((height, index) => (
        <span key={index} className="speech-waveform-bar" style={{ "--speech-rest": height } as CSSProperties} />
      ))}
    </div>
  </div>;
}
