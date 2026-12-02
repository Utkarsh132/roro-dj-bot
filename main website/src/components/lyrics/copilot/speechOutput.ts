/** Private sequential speech playback. No browser/system speech fallback. */
import { SpeechSpectrum } from "./speechSpectrum";
export const SPEECH_AUTH_RESET_EVENT = "rorodj:speech-auth-reset";
export type SpeechVoice = "female" | "male";
export type SpeechReference = { session_id: string; client_turn_id?: string; message_id?: number };
export type SpeechManifest = {
  job_id: string; state: "pending" | "synthesizing" | "ready" | "failed" | "cancelled";
  voice: SpeechVoice; complete: boolean; chunks: { index: number; url: string; duration_ms: number }[]; error?: string | null;
};
export type SpeechStatus = { available: boolean; voices?: { id: SpeechVoice; label: string; engine_voice?: string }[]; language?: string; reason?: string };
export type SpeechPhase = "idle" | "preparing" | "playing" | "paused" | "blocked" | "ready" | "failed";
export type SpeechState = { phase: SpeechPhase; messageKey: string | null; message: string; chunkIndex: number; voice: SpeechVoice };
export interface SpeechTransport {
  create(reference: SpeechReference, voice: SpeechVoice, signal: AbortSignal, requestId: string): Promise<SpeechManifest>;
  status(id: string, signal: AbortSignal): Promise<SpeechManifest>;
  audio(id: string, index: number, signal: AbortSignal): Promise<Blob>;
  cancel(id: string): Promise<unknown>;
  cancelRequest(id: string): Promise<unknown>;
  authorize(id: string, signal: AbortSignal): Promise<boolean>;
}
export interface SpeechAudio {
  src: string; preload: string; currentTime: number; playbackRate: number;
  readonly readyState?: number;
  readonly paused?: boolean;
  readonly ended?: boolean;
  readonly seeking?: boolean;
  play(): Promise<void>; pause(): void; load(): void; removeAttribute(name: string): void;
  addEventListener(name: string, listener: EventListener, options?: AddEventListenerOptions): void;
  removeEventListener(name: string, listener: EventListener): void;
}
export type SpeechPlatform = {
  audio(): SpeechAudio; objectURL(blob: Blob): string; revokeURL(url: string): void;
  delay(ms: number, signal: AbortSignal): Promise<void>; now(): number; id(): string;
};
export const browserSpeechPlatform: SpeechPlatform = {
  audio: () => new Audio(), objectURL: blob => URL.createObjectURL(blob), revokeURL: url => URL.revokeObjectURL(url), now: () => performance.now(), id: () => crypto.randomUUID(),
  delay: (ms, signal) => new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new DOMException("Cancelled", "AbortError")); return; }
    const abort = () => { clearTimeout(timer); reject(new DOMException("Cancelled", "AbortError")); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, ms);
    signal.addEventListener("abort", abort, { once: true });
  }),
};

/** At most one source/URL and one owned job; epochs fence every awaited result. */
export class SpeechPlayback {
  state: SpeechState = { phase: "idle", messageKey: null, message: "", chunkIndex: 0, voice: "female" };
  private epoch = 0;
  private request: AbortController | null = null;
  private job: string | null = null;
  private requestId: string | null = null;
  private audioHasStarted = false;
  private audio: SpeechAudio | null = null;
  private url: string | null = null;
  private analysisEnabled = false;
  private spectrum: SpeechSpectrum | null = null;
  private userPaused = false;
  private resumeWait: (() => void) | null = null;
  private playbackWait: (() => void) | null = null;
  private readonly lifetimeMs = 10 * 60_000;
  constructor(private transport: SpeechTransport, private change: (state: SpeechState) => void,
    private platform: SpeechPlatform = browserSpeechPlatform) {}
  get active(): boolean { return ["preparing", "playing", "paused", "blocked"].includes(this.state.phase); }
  subscribe(listener: (state: SpeechState) => void): () => void {
    this.change = listener;
    return () => { if (this.change === listener) this.change = () => {}; };
  }
  private update(next: Partial<SpeechState>) { this.state = { ...this.state, ...next }; this.change({ ...this.state }); }
  setAnalysisEnabled(enabled: boolean) {
    this.analysisEnabled = enabled;
    if (!enabled) this.spectrum = null;
  }
  readSpectrum(target: Uint8Array): boolean {
    const audio = this.audio;
    if (this.state.phase === "playing" && this.spectrum && audio &&
      !audio.paused && !audio.ended && !audio.seeking && (audio.readyState ?? 4) >= 3) {
      return this.spectrum.read(audio.currentTime, target);
    }
    target.fill(0);
    return false;
  }
  private releaseAudio() {
    this.spectrum = null;
    const audio = this.audio; this.audio = null; this.audioHasStarted = false;
    if (audio) { audio.pause(); audio.removeAttribute("src"); audio.load(); }
    if (this.url) { this.platform.revokeURL(this.url); this.url = null; }
    this.playbackWait?.(); this.playbackWait = null;
  }
  stop() {
    this.epoch += 1; this.request?.abort(); this.request = null;
    const id = this.job; this.job = null;
    const requestId = this.requestId; this.requestId = null;
    this.userPaused = false; this.resumeWait?.(); this.resumeWait = null;
    this.releaseAudio();
    if (id) void this.transport.cancel(id).catch(() => {});
    if (requestId) void this.transport.cancelRequest(requestId).catch(() => {});
    this.update({ phase: "idle", messageKey: null, message: "", chunkIndex: 0 });
  }
  pause() {
    if (!this.active) return;
    this.userPaused = true; this.audio?.pause(); this.update({ phase: "paused", message: "Speech paused." });
  }
  async resume() {
    if (this.state.phase !== "paused" && this.state.phase !== "blocked") return;
    const epoch = this.epoch;
    this.userPaused = false;
    if (this.audio) {
      const audio = this.audio;
      try {
        await audio.play();
        if (epoch !== this.epoch) { audio.pause(); return; }
        this.audioHasStarted = true;
        // Pause can arrive while the browser's play promise is pending.
        // Its later resolution must not override the user's newer intent.
        if (this.userPaused) { audio.pause(); this.update({ phase: "paused", message: "Speech paused." }); return; }
        this.update({ phase: "playing", message: "AI-generated speech playing." });
        this.resumeWait?.(); this.resumeWait = null;
      } catch (error) {
        if (epoch !== this.epoch) return;
        if (error instanceof Error && error.name === "NotAllowedError") this.update(this.userPaused
          ? { phase: "paused", message: "Speech paused." }
          : { phase: "blocked", message: "Choose Play to enable audio in this browser." });
        else this.fail("Speech playback failed. Your written answer is unchanged.");
      }
    } else { this.update({ phase: "preparing", message: "Preparing speech…" }); this.resumeWait?.(); this.resumeWait = null; }
  }
  private fail(message: string) {
    const messageKey = this.state.messageKey;
    this.stop(); this.update({ phase: "failed", messageKey, message });
  }
  private async waitWhilePaused(signal: AbortSignal, epoch: number) {
    while ((this.userPaused || this.state.phase === "blocked") && !signal.aborted && epoch === this.epoch) {
      await new Promise<void>(resolve => {
        const done = () => { signal.removeEventListener("abort", done); if (this.resumeWait === done) this.resumeWait = null; resolve(); };
        this.resumeWait = done; signal.addEventListener("abort", done, { once: true });
      });
    }
  }
  private async playChunk(blob: Blob, signal: AbortSignal, epoch: number) {
    if (signal.aborted || epoch !== this.epoch) return;
    this.releaseAudio();
    const audio = this.platform.audio(); this.audio = audio;
    const url = this.platform.objectURL(blob); this.url = url;
    audio.preload = "auto"; audio.src = url;
    // Analyze the same authorized bytes off the playback path. No extra stream or audio output.
    if (this.analysisEnabled && blob.size <= 4 * 1024 * 1024) {
      void blob.arrayBuffer().then(buffer => {
        if (this.analysisEnabled && this.audio === audio && !signal.aborted) {
          this.spectrum = SpeechSpectrum.fromWave(buffer);
        }
      }).catch(() => { /* Playback remains usable without analysis. */ });
    }
    const ended = new Promise<void>((resolve, reject) => {
      const done = () => { cleanup(); resolve(); };
      const failed = () => { cleanup(); reject(new Error("Audio decode or playback failed")); };
      const cleanup = () => { audio.removeEventListener("ended", done); audio.removeEventListener("error", failed); signal.removeEventListener("abort", done); if (this.playbackWait === done) this.playbackWait = null; };
      this.playbackWait = done;
      audio.addEventListener("ended", done, { once: true }); audio.addEventListener("error", failed, { once: true }); signal.addEventListener("abort", done, { once: true });
    });
    // Attach rejection handler before play()/pause awaits, avoiding unhandled media errors.
    void ended.catch(() => {});
    await this.waitWhilePaused(signal, epoch);
    if (signal.aborted || epoch !== this.epoch) return;
    try {
      if (!this.audioHasStarted) await audio.play();
      if (signal.aborted || epoch !== this.epoch) { audio.pause(); return; }
      this.audioHasStarted = true;
      if (this.userPaused) { audio.pause(); this.update({ phase: "paused", message: "Speech paused." }); }
      else this.update({ phase: "playing", message: "AI-generated speech playing." });
    } catch (error) {
      if (signal.aborted || epoch !== this.epoch) return;
      if (error instanceof Error && error.name === "NotAllowedError") {
        this.update(this.userPaused ? { phase: "paused", message: "Speech paused." }
          : { phase: "blocked", message: "Choose Play to enable audio in this browser." });
        await this.waitWhilePaused(signal, epoch); // One explicit action; no automatic play retry.
      } else throw error;
    }
    await ended;
    if (this.audio === audio) this.releaseAudio();
  }
  async start(reference: SpeechReference, voice: SpeechVoice, messageKey: string) {
    this.stop();
    const epoch = this.epoch; const request = new AbortController(); this.request = request;
    const signal = request.signal; const started = this.platform.now();
    const requestId = this.platform.id(); this.requestId = requestId;
    this.update({ phase: "preparing", messageKey, voice, chunkIndex: 0, message: "Preparing speech…" });
    let authWatch: Promise<void> | undefined;
    try {
      const manifest = await this.transport.create(reference, voice, signal, requestId);
      if (epoch !== this.epoch || signal.aborted) { void this.transport.cancel(manifest.job_id).catch(() => {}); return; }
      this.job = manifest.job_id;
      authWatch = (async () => {
        while (!signal.aborted && epoch === this.epoch) {
          await this.platform.delay(1000, signal);
          if (!signal.aborted && !await this.transport.authorize(manifest.job_id, signal)) throw new Error("Website session is unavailable. Speech stopped; text remains available.");
        }
      })().catch(error => { if (!signal.aborted && epoch === this.epoch) this.fail(error instanceof Error ? error.message : "Speech authorization failed."); });
      let next = 0; let current = manifest;
      while (!signal.aborted && epoch === this.epoch) {
        if (this.platform.now() - started > this.lifetimeMs) throw new Error("Speech timed out. Your written answer is unchanged.");
        if (current.job_id !== this.job || current.voice !== voice) throw new Error("Speech response did not match this answer.");
        if (current.state === "failed" || current.state === "cancelled") throw new Error(current.error || "Speech stopped before completion. Your written answer is unchanged.");
        const ordered = [...current.chunks].sort((a, b) => a.index - b.index);
        if (ordered.some((chunk, index) => chunk.index !== index)) throw new Error("Speech chunks arrived out of order.");
        if (next < ordered.length) {
          const blob = await this.transport.audio(this.job, next, signal);
          if (signal.aborted || epoch !== this.epoch) return;
          if (!blob.size || !/^(audio\/|application\/octet-stream)/.test(blob.type)) throw new Error("Speech audio was invalid.");
          this.update({ chunkIndex: next });
          await this.playChunk(blob, signal, epoch);
          if (signal.aborted || epoch !== this.epoch) return;
          next += 1;
          // The element has ended. Only show Pause once another chunk starts playing.
          if (current.complete && next === ordered.length) continue;
          if (!this.userPaused) this.update({ phase: "preparing", message: "Preparing the next speech segment…" });
        } else if (current.complete) {
          this.job = null; this.requestId = null;
          this.update({ phase: "ready", message: "Speech finished. Replay is available." }); return;
        } else {
          if (!this.userPaused) this.update({ phase: "preparing", message: "Preparing the next speech segment…" });
          await this.platform.delay(400, signal);
        }
        current = await this.transport.status(this.job, signal);
      }
    } catch (error) {
      if (!signal.aborted && epoch === this.epoch) {
        const key = this.state.messageKey;
        this.fail(error instanceof Error ? error.message : "Speech failed. Your written answer is unchanged.");
        this.update({ messageKey: key });
      }
    } finally {
      if (epoch === this.epoch) { request.abort(); this.request = null; this.releaseAudio(); }
      void authWatch;
    }
  }
}
