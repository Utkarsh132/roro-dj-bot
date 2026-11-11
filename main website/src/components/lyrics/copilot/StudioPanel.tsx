import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Pause, Play, Upload, Volume2 } from "lucide-react";
import { Visualizer3D } from "./Visualizer3D";
import { EQ_FREQUENCIES, EQ_FREQUENCY_LIMITS, EQ_PRESETS, applyEqPreset, buildEqGraph, flatEqSettings, normalizeEqSettings, predictedEqResponse, type EqGraph, type EqResponsePoint, type EqSettings, type StudioLive } from "./equalizer";
import { METER_WINDOW_SAMPLES, resetStereoMeters, startStereoMeterFrames } from "./stereoMeters";
import "./equalizer.css";

function fmtTime(t: number) { const safe = Number.isFinite(t) ? Math.max(0, t) : 0; return `${Math.floor(safe / 60)}:${String(Math.floor(safe % 60)).padStart(2, "0")}`; }
const gainText = (db: number) => `${db > 0 ? "+" : ""}${db.toFixed(1)}`;
function FallbackVisualizer({ active }: { active: boolean }) { return <div className={`visualizer ${active ? "active" : ""}`} aria-label="Animated audio visualizer"><div className="vinyl"><i /><b /></div><div className="spectrum">{Array.from({ length: 18 }, (_, i) => <span key={i} style={{ "--i": i } as React.CSSProperties} />)}</div></div>; }

function NumericControl({ label, value, min, max, step, onChange }: { label: string; value: number; min: number; max: number; step: number; onChange: (value: number) => void }) {
  const [draft, setDraft] = useState(String(value)); const editing = useRef(false);
  useEffect(() => { if (!editing.current) setDraft(String(value)); }, [value]);
  const commit = () => { editing.current = false; const parsed = draft.trim() ? Number(draft) : NaN; if (Number.isFinite(parsed)) { const next = Math.max(min, Math.min(max, parsed)); onChange(next); setDraft(String(next)); } else setDraft(String(value)); };
  return <input aria-label={label} type="number" min={min} max={max} step={step} value={draft} onFocus={() => { editing.current = true; }} onChange={event => { const text = event.target.value; setDraft(text); const number = text.trim() ? Number(text) : NaN; if (Number.isFinite(number) && number >= min && number <= max) onChange(number); }} onBlur={commit} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); } else if (event.key === "Escape") { setDraft(String(value)); editing.current = false; event.currentTarget.blur(); } }} />;
}

/** Meter frames touch only this leaf's DOM; they never update the page or scene. */
function StereoMeters({ graph, active, resetKey, isCurrentPlayback }: { graph: EqGraph | null; active: boolean; resetKey: unknown; isCurrentPlayback: () => boolean }) {
  const labels = useRef<(HTMLOutputElement | null)[]>([]), bars = useRef<(HTMLSpanElement | null)[]>([]), peakHold = useRef([0, 0, 0, 0]);
  const alert = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => { resetStereoMeters(peakHold.current, { labels: labels.current, bars: bars.current, alert: alert.current }); }, [resetKey]);
  useLayoutEffect(() => startStereoMeterFrames({ graph, active, peakHold: peakHold.current, targets: () => ({ labels: labels.current, bars: bars.current, alert: alert.current }), isCurrentPlayback }), [graph, active, resetKey, isCurrentPlayback]);
  return <section className="eq-levels" aria-label="Measured stereo playback levels"><div className="eq-level-grid">{["Input L", "Input R", "Output L", "Output R"].map((name, index) => <div className="eq-meter" key={name}><span>{name}</span><div className="eq-meter-track" aria-hidden="true"><span ref={node => { bars.current[index] = node; }} /></div><output aria-label={`${name} sample peak`} ref={node => { labels.current[index] = node; }}>−∞ dBFS</output></div>)}</div><p ref={alert}>Play audio to measure input/output sample peaks.</p><p className="eq-help">Sample-peak snapshots and peak hold, not LUFS or true peak. Brief peaks between snapshots can be missed. A mono source has no separate right-channel signal.</p><button type="button" className="ghost-button" onClick={() => { peakHold.current.fill(0); if (alert.current) alert.current.textContent = active && graph ? "Peak hold cleared. Measuring new playback sample peaks." : "Peak hold cleared. Play audio to measure input/output sample peaks."; }}>Clear peak hold</button></section>;
}

function ResponseCurve({ points, native, sampleRate, sampleRateKnown, bypassed }: { points: EqResponsePoint[]; native: boolean; sampleRate: number; sampleRateKnown: boolean; bypassed: boolean }) {
  const bounds = Math.max(12, Math.ceil(Math.max(...points.map(point => Math.abs(point.db)), 0) / 6) * 6);
  const width = 640, height = 174, left = 38, right = 14, top = 15, bottom = 28, maxHz = Math.min(20000, sampleRate * .45);
  const x = (hz: number) => left + Math.log(hz / 20) / Math.log(maxHz / 20) * (width - left - right);
  const y = (db: number) => top + (bounds - db) / (2 * bounds) * (height - top - bottom);
  const path = points.map((point, i) => `${i ? "L" : "M"}${x(point.frequencyHz).toFixed(2)},${y(point.db).toFixed(2)}`).join(" ");
  return <figure className="eq-response"><figcaption>Predicted filter response · {bypassed ? "EQ bypassed" : "eight peaking filters"}</figcaption><svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${bypassed ? "Flat bypass" : "Equalizer"} response calculated from ${native ? "the actual Web Audio filter nodes" : "the selected target controls"}; no audio measurement`}><title>Filter response, not measured audio spectrum</title>{[-bounds, 0, bounds].map(db => <g key={db}><line x1={left} x2={width - right} y1={y(db)} y2={y(db)} /><text x={left - 5} y={y(db) + 4} textAnchor="end">{db > 0 ? "+" : ""}{db}</text></g>)}{[60, 250, 1000, 4000, 16000].filter(hz => hz <= maxHz).map(hz => <g key={hz}><line x1={x(hz)} x2={x(hz)} y1={top} y2={height - bottom} /><text x={x(hz)} y={height - 7} textAnchor="middle">{hz >= 1000 ? `${hz / 1000}k` : hz} Hz</text></g>)}<path d={path} className="eq-response-path" /></svg><p className="eq-help">{native ? `Native filter calculation at ${sampleRate.toLocaleString()} Hz sample rate.` : sampleRateKnown ? `Target calculation at the actual ${sampleRate.toLocaleString()} Hz sample rate; native response updates during playback.` : `Target calculation assuming ${sampleRate.toLocaleString()} Hz until playback starts.`} Excludes output trim and volume. This predicts processing; it does not establish how your track sounds.</p></figure>;
}

export function StudioPanel({ file, setFile, onLive, visible }: { file: File | null; setFile: (f: File) => void; onLive: (s: StudioLive) => void; visible: boolean }) {
  const [settings, setSettings] = useState<EqSettings>(flatEqSettings), [playing, setPlaying] = useState(false), [volume, setVolume] = useState(.8);
  const [time, setTime] = useState(0), [duration, setDuration] = useState(0), [error, setError] = useState("");
  const [graph, setGraph] = useState<EqGraph | null>(null), [nativePoints, setNativePoints] = useState<{ signature: string; points: EqResponsePoint[] } | null>(null);
  const audio = useRef<HTMLAudioElement>(null), ctx = useRef<AudioContext | null>(null), currentGraph = useRef<EqGraph | null>(null), togglePending = useRef(false), playEpoch = useRef(0);
  const loadedSource = useRef<{ file: File; url: string; meterAfter: number } | null>(null);
  const isCurrentPlayback = useCallback(() => {
    const source = loadedSource.current, element = audio.current;
    return Boolean(file && source && source.file === file && element && element.src === source.url && !element.paused && !element.ended && performance.now() >= source.meterAfter);
  }, [file]);
  const sampleRate = graph?.context.sampleRate ?? 48000;
  const curveSignature = JSON.stringify({ settings, sampleRate });
  const matchedNativePoints = nativePoints?.signature === curveSignature ? nativePoints.points : null;
  const response = useMemo(() => predictedEqResponse(settings, sampleRate), [settings, sampleRate]);
  useEffect(() => {
    playEpoch.current += 1; const element = audio.current; if (!element) return;
    loadedSource.current = null; element.pause(); const url = file ? URL.createObjectURL(file) : "";
    if (url) element.src = url; else element.removeAttribute("src");
    element.load();
    loadedSource.current = file ? { file, url, meterAfter: Infinity } : null;
    return () => { playEpoch.current += 1; loadedSource.current = null; element.pause(); element.removeAttribute("src"); element.load(); if (url) URL.revokeObjectURL(url); };
  }, [file]);
  useEffect(() => () => { playEpoch.current += 1; audio.current?.pause(); currentGraph.current?.dispose(); currentGraph.current = null; void ctx.current?.close(); ctx.current = null; }, []);
  useEffect(() => {
    const pause = () => { if (!visible || document.hidden) { playEpoch.current += 1; audio.current?.pause(); void ctx.current?.suspend(); setPlaying(false); } };
    pause(); document.addEventListener("visibilitychange", pause);
    return () => document.removeEventListener("visibilitychange", pause);
  }, [visible]);
  useEffect(() => {
    if (!graph) return;
    graph.update(settings, volume);
    const timer = window.setTimeout(() => { setNativePoints(graph.context.state === "running" ? { signature: curveSignature, points: graph.response() } : null); }, 65);
    return () => clearTimeout(timer);
  }, [graph, settings, volume, curveSignature, playing]);
  useLayoutEffect(() => { onLive({ gains: settings.bands.map(band => band.gainDb), bands: settings.bands.map(band => ({ ...band })), bypassed: settings.bypassed, outputGainDb: settings.outputGainDb, volume, sampleRateHz: graph?.context.sampleRate, playing, time }); }, [settings, volume, graph, playing, time, onLive]);
  const ensureGraph = () => {
    if (currentGraph.current) return currentGraph.current;
    const element = audio.current; if (!element) throw new Error("Player unavailable");
    const Constructor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Constructor) throw new Error("Web Audio is unavailable in this browser");
    const context = new Constructor(); ctx.current = context; element.volume = 1;
    const next = buildEqGraph(context, context.createMediaElementSource(element), settings, volume);
    currentGraph.current = next; setGraph(next); setSettings(previous => normalizeEqSettings(previous, context.sampleRate)); return next;
  };
  const toggle = async () => {
    const element = audio.current; if (!element) return;
    if (!element.paused) { playEpoch.current += 1; element.pause(); setPlaying(false); return; }
    if (togglePending.current) return;
    togglePending.current = true; const epoch = playEpoch.current;
    try { const next = ensureGraph(); await (next.context as AudioContext).resume(); if (epoch !== playEpoch.current || !visible || document.hidden) return; await element.play(); if (epoch !== playEpoch.current) { element.pause(); return; } setPlaying(true); setError(""); }
    catch { if (epoch !== playEpoch.current) return; setError("This audio file could not be played. Try a supported WAV, MP3 or AAC/M4A file and press Play again."); setPlaying(false); }
    finally { togglePending.current = false; }
  };
  const changeBand = (index: number, key: "frequencyHz" | "gainDb" | "q", value: number) => { if (!Number.isFinite(value)) return; setSettings(previous => normalizeEqSettings({ ...previous, bands: previous.bands.map((band, i) => i === index ? { ...band, [key]: value } : band) }, sampleRate)); };
  const seek = (value: number) => { const element = audio.current; if (!element || !Number.isFinite(value)) return; const next = Math.max(0, Math.min(duration, value)); element.currentTime = next; setTime(next); };
  return <section className="studio-page eq-upgrade"><section className="panel deck-panel"><div><span className="eyebrow">Browser studio</span><h2>{file?.name ?? "No track loaded"}</h2><p>{file ? "Non-destructive eight-band EQ on browser playback. Original audio stays unchanged." : "Load an audio file to play it and shape the sound."}</p></div>
    <Visualizer3D analyser={graph?.visualizer ?? null} playing={playing} visible={visible} fallback={<FallbackVisualizer active={playing && visible} />} />
    <audio ref={audio} onEmptied={() => { setPlaying(false); setTime(0); setDuration(0); setError(""); }} onLoadStart={() => { setPlaying(false); setTime(0); setDuration(0); setError(""); }} onTimeUpdate={event => setTime(event.currentTarget.currentTime)} onLoadedMetadata={event => setDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0)} onPlay={() => {
      // Let the previous source's analyser window drain before measuring this playback.
      const source = loadedSource.current;
      if (source && source.file === file) source.meterAfter = performance.now() + METER_WINDOW_SAMPLES / (ctx.current?.sampleRate ?? 48000) * 1000;
      setPlaying(true);
    }} onPause={() => { setPlaying(false); void ctx.current?.suspend(); }} onEnded={() => { setPlaying(false); void ctx.current?.suspend(); }} onError={() => { if (file) { setError("Could not load this audio file. Check that your browser supports its format."); setPlaying(false); } }} />
    <div className="seek-row"><span>{fmtTime(time)}</span><input aria-label="Seek" type="range" min={0} max={duration || 0} step={.1} value={Math.min(time, duration || 0)} disabled={!file || !duration} onChange={event => seek(Number(event.target.value))} /><span>{fmtTime(duration)}</span></div>
    <div className="transport-row"><button type="button" className="transport-button" disabled={!file} onClick={() => { void toggle(); }}>{playing ? <Pause size={18} /> : <Play size={18} />}{playing ? "Pause" : "Play"}</button><label className="ghost-button"><Upload size={16} />{file ? "Change track" : "Load track"}<input aria-label="Load Studio audio" type="file" accept=".wav,.flac,.ogg,.mp3,.m4a,.aac,audio/*" hidden onChange={event => { const next = event.target.files?.[0]; if (next) { audio.current?.pause(); setFile(next); } event.target.value = ""; }} /></label><label className="volume"><Volume2 size={18} aria-hidden="true" /><span className="sr-only">Playback volume</span><input aria-label="Volume" type="range" min={0} max={1} step={.01} value={volume} onChange={event => setVolume(Number(event.target.value))} /><output>{Math.round(volume * 100)}%</output></label></div>
    {error && <p className="error-text" role="alert">{error}</p>}</section>
    <section className="panel eq-panel"><div className="panel-title"><div><span className="eyebrow">Tone control</span><h2>Eight-band EQ</h2></div><div className="eq-actions"><button type="button" className="ghost-button" aria-pressed={settings.bypassed} onClick={() => setSettings(previous => ({ ...previous, bypassed: !previous.bypassed }))}>{settings.bypassed ? "Enable EQ" : "Bypass EQ"}</button><button type="button" className="ghost-button" onClick={() => setSettings(previous => normalizeEqSettings({ ...flatEqSettings(), bypassed: previous.bypassed }, sampleRate))}>Flat reset</button></div></div>
      <p className="eq-help">{settings.bypassed ? "EQ is bypassed; your eight band settings are retained. Trim and playback volume remain active." : "Eight peaking filters are active. Start with cuts and compare at a fair playback level."}</p>
      <div className="eq-presets" aria-label="Equalizer presets">{EQ_PRESETS.map(preset => <button type="button" className="ghost-button" key={preset.id} title={preset.description} onClick={() => setSettings(previous => normalizeEqSettings(applyEqPreset(previous, preset.id), sampleRate))}>{preset.name}</button>)}</div>
      <details className="eq-preset-values"><summary>Preset values and scope</summary><ul>{EQ_PRESETS.map(preset => <li key={preset.id}><b>{preset.name}:</b> {preset.description} All use the labelled default centre frequencies and Q 1.1. Presets keep bypass state and playback volume; they change trim as stated.</li>)}</ul></details>
      <ResponseCurve points={matchedNativePoints ?? response} native={Boolean(matchedNativePoints)} sampleRate={sampleRate} sampleRateKnown={Boolean(graph)} bypassed={settings.bypassed} />
      <div className="eq-controls">{settings.bands.map((band, index) => <fieldset className="eq-band-card" key={EQ_FREQUENCIES[index]}><legend>Band {index + 1} · {band.frequencyHz >= 1000 ? `${(band.frequencyHz / 1000).toFixed(2).replace(/0+$/, "").replace(/\.$/, "")} kHz` : `${Math.round(band.frequencyHz)} Hz`}</legend><input className="eq-gain-range" aria-label={`${band.frequencyHz} Hz EQ`} aria-valuetext={`${gainText(band.gainDb)} dB gain at ${band.frequencyHz} Hz`} type="range" min={-12} max={12} step={.1} value={band.gainDb} onChange={event => changeBand(index, "gainDb", Number(event.target.value))} /><label>Gain (dB)<NumericControl label={`Band ${index + 1} gain in dB`} min={-12} max={12} step={.1} value={band.gainDb} onChange={value => changeBand(index, "gainDb", value)} /></label><details><summary>Frequency / Q</summary><label>Frequency (Hz)<NumericControl label={`Band ${index + 1} frequency in Hz`} min={Math.min(EQ_FREQUENCY_LIMITS[index][0], sampleRate * .45)} max={Math.min(EQ_FREQUENCY_LIMITS[index][1], sampleRate * .45)} step={1} value={band.frequencyHz} onChange={value => changeBand(index, "frequencyHz", value)} /></label><label>Q<NumericControl label={`Band ${index + 1} Q`} min={.2} max={8} step={.1} value={band.q} onChange={value => changeBand(index, "q", value)} /></label></details></fieldset>)}</div>
      <label className="eq-output-trim">Output trim <input aria-label="Output trim in dB" type="range" min={-24} max={6} step={.1} value={settings.outputGainDb} onChange={event => setSettings(previous => ({ ...previous, outputGainDb: Number(event.target.value) }))} /><output>{gainText(settings.outputGainDb)} dB</output></label><p className="eq-help">Trim affects both active and bypassed playback. Playback volume is a separate final control. No processed export is created by this player.</p>
      <StereoMeters graph={graph} active={playing && visible} resetKey={file} isCurrentPlayback={isCurrentPlayback} />
    </section></section>;
}
