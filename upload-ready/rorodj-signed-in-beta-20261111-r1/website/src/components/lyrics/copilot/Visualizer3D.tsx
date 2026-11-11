import { Component, lazy, ReactNode, Suspense, useEffect, useState } from "react";
import type { ScenePalette } from "./Scene3D";
import { useVisualActivity } from "./visualActivity";

const Scene3D = lazy(() => import("./Scene3D"));

// Website tokens use OKLCH. Convert through a local canvas so Three.js also
// receives the same sRGB color on versions that cannot parse modern CSS colors.
function sceneColor(value: string, fallback: string): string {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const context = canvas.getContext("2d");
  if (!context) return fallback;
  context.fillStyle = value || fallback;
  context.fillRect(0, 0, 1, 1);
  const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
  return `rgb(${red}, ${green}, ${blue})`;
}

function readPalette(): ScenePalette {
  const root = document.documentElement;
  const css = getComputedStyle(document.querySelector(".copilot-native") || root);
  const accent = sceneColor(css.getPropertyValue("--accent").trim(), "#eaaa00");
  return {
    accent,
    accent2: sceneColor(css.getPropertyValue("--accent-2").trim(), accent),
    dark: true,
  };
}

function canRender3D(): boolean {
  const nav = navigator as Navigator & { deviceMemory?: number };
  if ((nav.hardwareConcurrency ?? 8) < 4 || (nav.deviceMemory ?? 8) < 4) return false;
  return true;
}

type Props = { analyser: AnalyserNode | null; playing: boolean; fallback: ReactNode; visible?: boolean };

/** Scene failures must never interrupt the player or chat. */
class SceneBoundary extends Component<{ children: ReactNode; fallback: ReactNode; onFailure: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { this.props.onFailure(); }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

export function Visualizer3D({ analyser, playing, fallback, visible = true }: Props) {
  const { element: elementRef, active } = useVisualActivity(visible);
  const [supported] = useState(canRender3D);
  const [failed, setFailed] = useState(false);
  const [palette, setPalette] = useState<ScenePalette>(readPalette);
  useEffect(() => {
    const update = () => setPalette(readPalette());
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-accent"] });
    return () => { observer.disconnect(); };
  }, []);
  // Mount only while visible and active; hidden/background/reduced-motion
  // views release the scene without changing playback or adding a switch.
  return (
    <div ref={elementRef} style={{ display: "grid", justifyItems: "center", gap: 8 }}>
      {!supported || !active || failed ? fallback : <div className="viz3d" role="img" aria-label="3D audio-reactive visualizer">
        <SceneBoundary fallback={fallback} onFailure={() => setFailed(true)}>
          <Suspense fallback={fallback}>
            <Scene3D analyser={analyser} playing={playing} active={active} palette={palette} />
          </Suspense>
        </SceneBoundary>
      </div>}

    </div>
  );
}
