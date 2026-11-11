/** Local speech capture lifecycle. No browser SpeechRecognition/cloud service. */
export type VoicePhase = "idle" | "permission" | "listening" | "transcribing" | "stopped" | "failed";
export type VoiceSnapshot = { phase: VoicePhase; message: string };
export type VoiceAvailability = { available: boolean; recording_available?: boolean; max_recording_seconds: number; max_upload_bytes: number };
export type VoiceTranscript = { text: string; requires_review: boolean };
type Track = { stop(): void };
export type VoiceStream = { getTracks(): Track[] };
export type VoiceRecorder = {
  state: string; mimeType: string;
  ondataavailable: ((event: { data: Blob }) => void) | null;
  onstop: (() => void) | null;
  onerror: ((event: { error?: { name?: string } }) => void) | null;
  start(timeslice: number): void; stop(): void;
};
export type VoiceEnvironment = {
  secure: boolean; supported: boolean;
  acquire(): Promise<VoiceStream>;
  recorder(stream: VoiceStream): VoiceRecorder;
  setTimer(callback: () => void, milliseconds: number): unknown;
  clearTimer(timer: unknown): void;
};
export type VoiceOptions = {
  availability(signal: AbortSignal): Promise<VoiceAvailability>;
  transcribe(audio: Blob, signal: AbortSignal): Promise<VoiceTranscript>;
  getDraft(): string;
  setDraft(value: string): void;
  onState(snapshot: VoiceSnapshot): void;
};

export function voiceFilename(audio: Blob): string {
  const mime = audio.type.split(";")[0];
  return `voice.${["audio/mp4", "audio/x-m4a"].includes(mime) ? "m4a" : mime === "audio/ogg" ? "ogg" : ["audio/wav", "audio/x-wav"].includes(mime) ? "wav" : mime === "audio/mpeg" ? "mp3" : "webm"}`;
}

export function appendVoiceTranscript(draft: string, transcript: string): string {
  const speech = transcript.trim();
  return speech ? draft + (draft && !/\s$/.test(draft) ? " " : "") + speech : draft;
}

export function browserVoiceEnvironment(): VoiceEnvironment {
  return {
    secure: typeof window !== "undefined" && window.isSecureContext,
    supported: typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined",
    acquire: () => navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true }, video: false }),
    recorder: stream => {
      const mimeType = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus"]
        .find(mime => MediaRecorder.isTypeSupported(mime));
      const native = new MediaRecorder(stream as MediaStream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 32000 });
      const recorder: VoiceRecorder = {
        get state() { return native.state; }, get mimeType() { return native.mimeType; },
        ondataavailable: null, onstop: null, onerror: null,
        start: timeslice => native.start(timeslice), stop: () => native.stop(),
      };
      native.ondataavailable = event => recorder.ondataavailable?.({ data: event.data });
      native.onstop = () => recorder.onstop?.();
      native.onerror = () => recorder.onerror?.({ error: { name: "NotReadableError" } });
      return recorder;
    },
    setTimer: (callback, milliseconds) => setTimeout(callback, milliseconds),
    clearTimer: timer => clearTimeout(timer as ReturnType<typeof setTimeout>),
  };
}

function friendlyFailure(reason: unknown): string {
  const name = reason && typeof reason === "object" && "name" in reason ? String(reason.name) : "";
  if (["NotAllowedError", "PermissionDeniedError", "SecurityError"].includes(name)) return "Microphone permission was denied. Allow it in your browser settings to use voice input.";
  if (["NotFoundError", "DevicesNotFoundError"].includes(name)) return "No microphone was found. Connect one, then try voice input again.";
  if (["NotReadableError", "TrackStartError"].includes(name)) return "The microphone is busy or unavailable. Close other recording apps and try again.";
  if (reason instanceof TypeError) return "Could not reach local transcription. Your typed text is unchanged; reconnect and try again.";
  return reason instanceof Error && reason.message ? reason.message : "Voice input failed. Your typed text is unchanged.";
}

export class VoiceInputController {
  snapshot: VoiceSnapshot = { phase: "idle", message: "" };
  private epoch = 0;
  private stream: VoiceStream | null = null;
  private recorder: VoiceRecorder | null = null;
  private request: AbortController | null = null;
  private timer: unknown = null;
  private chunks: Blob[] = [];
  private bytes = 0;
  private maximumBytes = 4 * 1024 * 1024;
  private finishing = false;
  private disposed = false;
  constructor(private options: VoiceOptions, private environment = browserVoiceEnvironment()) {}
  get active(): boolean { return ["permission", "listening", "transcribing"].includes(this.snapshot.phase); }
  private publish(phase: VoicePhase, message: string) { this.snapshot = { phase, message }; if (!this.disposed) this.options.onState(this.snapshot); }
  private clearTimer() { if (this.timer !== null) this.environment.clearTimer(this.timer); this.timer = null; }
  private release() {
    this.clearTimer();
    const recorder = this.recorder; this.recorder = null;
    if (recorder) { recorder.ondataavailable = null; recorder.onstop = null; recorder.onerror = null; if (recorder.state !== "inactive") try { recorder.stop(); } catch { /* tracks still released below */ } }
    this.stream?.getTracks().forEach(track => track.stop()); this.stream = null;
  }
  cancel(message = "Voice input stopped. Your typed text is unchanged."): void {
    this.epoch += 1; this.request?.abort(); this.request = null; this.release(); this.chunks = []; this.bytes = 0; this.finishing = false;
    this.publish("stopped", message);
  }
  dispose(): void { this.disposed = true; this.cancel(); }
  private fail(message: string): void { this.cancel(); this.publish("failed", message); }
  async toggle(): Promise<void> { if (this.snapshot.phase === "listening") this.finish(); else if (this.active) this.cancel(); else await this.start(); }
  finish(): void {
    if (this.snapshot.phase !== "listening" || !this.recorder || this.finishing) return;
    this.finishing = true; this.clearTimer();
    try { this.recorder.stop(); } catch { this.fail("Could not finish recording. Your typed text is unchanged."); }
  }
  async start(): Promise<void> {
    if (this.active || this.disposed) return;
    if (!this.environment.secure) { this.fail("Voice input requires HTTPS or this computer's localhost preview."); return; }
    if (!this.environment.supported) { this.fail("This browser cannot record audio. Use a browser with microphone and MediaRecorder support, or keep typing."); return; }
    const epoch = ++this.epoch; this.chunks = []; this.bytes = 0; this.finishing = false;
    this.request = new AbortController(); const request = this.request;
    this.publish("permission", "Checking local transcription and requesting microphone permission…");
    this.timer = this.environment.setTimer(() => this.fail("Microphone setup timed out. Your typed text is unchanged."), 15000);
    try {
      const available = await this.options.availability(request.signal);
      if (epoch !== this.epoch) return;
      if (available.recording_available === false) throw Error("Live microphone capture is not included in this release. Upload an existing recording or keep typing.");
      if (!available.available || !Number.isFinite(available.max_recording_seconds) || available.max_recording_seconds <= 0
          || !Number.isFinite(available.max_upload_bytes) || available.max_upload_bytes <= 0) throw Error("Local voice transcription is unavailable. Your text is safe; you can keep typing.");
      this.maximumBytes = Math.min(4 * 1024 * 1024, available.max_upload_bytes);
      const stream = await this.environment.acquire();
      if (epoch !== this.epoch) { stream.getTracks().forEach(track => track.stop()); return; }
      this.stream = stream; this.clearTimer();
      const recorder = this.environment.recorder(stream); this.recorder = recorder;
      recorder.ondataavailable = event => {
        if (epoch !== this.epoch || !event.data.size) return;
        this.bytes += event.data.size;
        if (this.bytes > this.maximumBytes) { this.fail("Voice recording reached its size limit. Try a shorter recording."); return; }
        this.chunks.push(event.data);
      };
      recorder.onerror = event => { if (epoch === this.epoch) this.fail(friendlyFailure(event.error)); };
      recorder.onstop = () => { if (epoch === this.epoch) void this.transcribe(epoch, recorder.mimeType, request); };
      recorder.start(250);
      this.publish("listening", "Listening. Stop voice input when you are ready to transcribe.");
      this.timer = this.environment.setTimer(() => this.finish(), Math.min(45, available.max_recording_seconds) * 1000);
    } catch (reason) { if (epoch === this.epoch) this.fail(friendlyFailure(reason)); }
  }
  async transcribeRecording(recording: Blob): Promise<void> {
    if (this.active || this.disposed) return;
    if (!this.environment.secure) { this.fail("Voice input requires HTTPS or this computer's localhost preview."); return; }
    const epoch = ++this.epoch; this.request = new AbortController(); const request = this.request;
    this.publish("permission", "Checking local transcription for your recording…");
    this.timer = this.environment.setTimer(() => this.fail("Local transcription setup timed out. Your typed text is unchanged."), 15000);
    try {
      const available = await this.options.availability(request.signal);
      if (epoch !== this.epoch) return;
      if (!available.available || !Number.isFinite(available.max_upload_bytes) || available.max_upload_bytes <= 0) throw Error("Local voice transcription is unavailable. Your text is safe; you can keep typing.");
      if (!recording.size || recording.size > Math.min(4 * 1024 * 1024, available.max_upload_bytes)) throw Error("Choose a voice recording of 4 MiB or less and at most 45 seconds.");
      let mime = recording.type.split(";")[0];
      if (!mime && "name" in recording && typeof recording.name === "string") {
        const suffix = recording.name.toLowerCase().split(".").pop() ?? "";
        mime = ({ wav: "audio/wav", m4a: "audio/mp4", mp4: "audio/mp4", webm: "audio/webm", ogg: "audio/ogg", mp3: "audio/mpeg" } as Record<string, string>)[suffix] ?? "";
      }
      if (!["audio/wav", "audio/x-wav", "audio/mp4", "audio/x-m4a", "audio/webm", "audio/ogg", "audio/mpeg"].includes(mime)) throw Error("Choose a WAV, M4A, WebM, OGG or MP3 voice recording.");
      this.clearTimer();
      await this.transcribeBlob(epoch, new Blob([recording], { type: mime }), request);
    } catch (reason) { if (epoch === this.epoch) this.fail(friendlyFailure(reason)); }
  }
  private async transcribe(epoch: number, mime: string, request: AbortController): Promise<void> {
    if (this.snapshot.phase !== "listening") return;
    const audio = new Blob(this.chunks, { type: mime || this.chunks[0]?.type || "audio/webm" }); this.chunks = [];
    this.release();
    if (!audio.size) { this.fail("No audio was recorded. Check the microphone and try again."); return; }
    await this.transcribeBlob(epoch, audio, request);
  }
  private async transcribeBlob(epoch: number, audio: Blob, request: AbortController): Promise<void> {
    this.publish("transcribing", "Transcribing locally. The microphone is off; your text will remain editable.");
    this.timer = this.environment.setTimer(() => this.fail("Local transcription timed out. Try a shorter recording; your typed text is unchanged."), 50000);
    try {
      const result = await this.options.transcribe(audio, request.signal);
      if (epoch !== this.epoch) return;
      if (!result.text?.trim() || result.text.length > 4000 || result.requires_review !== true) throw Error("No clear speech was recognized. Try again closer to the microphone.");
      this.options.setDraft(appendVoiceTranscript(this.options.getDraft(), result.text));
      this.clearTimer(); this.request = null;
      this.publish("stopped", "Speech added to your draft. Review it before sending.");
    } catch (reason) { if (epoch === this.epoch) this.fail(friendlyFailure(reason)); }
  }
}
