/** Opt-in, content-free evaluation. Never stores text, account/session IDs or credentials. */
import { ContentGaps, type GapSummary } from './streamObservations';
export type LatencySurface = "standalone" | "website-embedded" | "legacy-embedded";
export type LatencyOutcome = "running" | "accepted" | "failed" | "cancelled";
export type LatencyInputSource = "send-click" | "enter-key" | "suggestion-click" | "retry-click" | "form-submit" | "handler-entry" | "steering-instruction";
export type LatencySubmission = { at: number; handlerAt: number; source: LatencyInputSource;
  clock: "event-monotonic" | "event-epoch" | "handler-entry" | "inherited-instruction" };
type Mark = "chat_request_dispatch" | "chat_response_headers" | "chat_first_chunk" | "chat_first_delta" |
  "chat_done_event" | "chat_stream_closed" | "audio_start" | "audio_complete" |
  "audio_request_dispatch" | "audio_response_headers" | "accepted_received";
export type LatencySnapshot = {
  trace_id: string; client_turn_id: string; client_attempt: number; surface: LatencySurface; outcome: LatencyOutcome; submitted_at_monotonic_ms: number;
  input_source?: LatencyInputSource; input_clock?: LatencySubmission["clock"]; input_handler_delay_ms?: number;
  marks_ms: Partial<Record<Mark, number>>; stages: { stage: string; at_ms: number }[];
  instructions: { sequence: number; submitted_ms: number }[]; revision: number;
  http_request_id?: string; accepted_request_id?: string; accepted_revision?: number;
  buffered?: boolean; quality_status?: string; retry_count?: number; backend_ms?: Record<string, number>; proxy_ms?: Record<string, number>;
  backend_metrics?: Record<string, number>;
  stream_error?: number; incomplete_output?: number;
  candidate_visible_ms: Record<string, number>; accepted_reply_visible_ms?: number;
  first_accepted_answer_text_visible_ms?: number; accepted_latest_instruction_ms?: number;
  latest_instruction_to_first_accepted_text_ms?: number;
  browser_transport?: GapSummary;
  content?: Record<string, { parsed_delta: GapSummary; paint_opportunity: GapSummary }>;
  long_tasks?: { supported: boolean; count: number; total_ms: number; max_ms: number };
};
const proxyStages = new Set(["proxy_auth", "proxy_body", "proxy_authorization", "upstream_headers", "proxy_headers_total"]);
const stages = new Set(["analyzing_audio", "preparing", "retrieving", "generating", "validating", "correcting", "continuing", "saving", "updating", "draining"]);
const safeId = /^(?:[a-f\d]{32}|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})$/i;
const backendMetric = /^(?:(?:(?:correction|continuation)_)?(?:(?:provider_(?:raw|visible)_|api_delta_dispatch_)(?:chunk_count|chars|first_content_ms|last_content_ms|gap_count|gap_max_ms|gap_sample_count|gap_overflow_count|gap_p95_ms|gap_p95_exact|observation_failures)|provider_(?:done_marker|finish_stop|finish_length|finish_other|terminal_observed|terminal_confirmed|terminal_confirmation_ms|control_confirmation_required|control_confirmation_attempted|control_confirmed|control_completed|control_stopped|control_failed|bounded_context_checked|bounded_prompt_tokens)|output_truncated|path_(?:application|model_streamed|model_buffered)|buffered_(?:constraints|output_kind|lyric_policy|application|tool|audio|production|web))|initial_output_truncated|continuation_count)$/;
const backendMetricFlag = /^(?:(?:(?:correction|continuation)_)?(?:provider_(?:done_marker|finish_(?:stop|length|other)|terminal_(?:observed|confirmed)|control_confirmation_required|control_confirmation_attempted|control_confirmed|control_completed|control_stopped|control_failed|bounded_context_checked)|(?:provider_(?:raw|visible)|api_delta_dispatch)_gap_p95_exact|output_truncated|path_(?:application|model_streamed|model_buffered)|buffered_(?:constraints|output_kind|lyric_policy|application|tool|audio|production|web))|initial_output_truncated|continuation_count)$/;
// Three provider receipts (initial, continuation and correction) plus dispatch
// and buffering currently emit136 content metrics. Keep that full set while
// bounding optional diagnostics independently of response acceptance.
const MAX_BACKEND_CONTENT_METRICS = 160;
const MAX_BACKEND_MS_METRICS = 128;
const backendDurationNames = new Set([
  "first_text_ms", "total_ms", "preparation_ms", "generation_ms", "initial_generation_ms",
  "validation_ms", "correction_ms", "persistence_ms", "continuation_preparation_ms",
  "continuation_ms", "theory_ms", "search_ms", "page_verification_ms", "replay_ms",
]);
const apiTimingNames = new Set([
  "body_read", "authentication", "authorization", "audio_preflight", "admission",
  "active_turn", "history_load", "audio_evidence_load", "knowledge_retrieval",
  "pronunciation", "website_verification", "provider_drain", "provider_prompt_build",
  "music_catalogue", "provider_terminal_confirmation", "provider_prompt_count", "continuation_authorization",
  "response_headers", "response_first_body", "entry_to_provider_submit", "entry_to_provider_headers",
  "entry_to_provider_content", "entry_to_first_delta", "entry_to_acceptance", "elapsed", "total",
].map(name => `api_${name}_ms`));
function knownBackendMilliseconds(key: string): boolean {
  return backendDurationNames.has(key) || apiTimingNames.has(key)
    || key.endsWith("_ms") && backendMetric.test(key)
    || /^(?:(?:correction|continuation)_)?(?:prompt_build|provider_(?:headers|first_content|stream|content_to_end))_ms$/.test(key);
}
const round = (value: number) => Math.round(value * 1000) / 1000;
export const latencyNow = () => performance.now();
const inputSources = new Set<LatencyInputSource>(["send-click", "enter-key", "suggestion-click", "retry-click", "form-submit", "handler-entry", "steering-instruction"]);
/** Browser event creation precedes dispatch; retain that wait in input-to-paint
 * measurements. Invalid/future timestamps use an explicitly labelled fallback.
 * Epoch event clocks are normalized to the same performance.timeOrigin.
 */
export function latencySubmissionTime(timestamp?: number, source: LatencyInputSource = "handler-entry",
  handlerAt = latencyNow(), timeOrigin = performance.timeOrigin): LatencySubmission {
  const now = Number.isFinite(handlerAt) && handlerAt >= 0 && handlerAt <= Number.MAX_SAFE_INTEGER ? handlerAt : latencyNow();
  const safeSource = inputSources.has(source) ? source : "handler-entry";
  if (typeof timestamp === "number" && Number.isFinite(timestamp) && timestamp > 0) {
    if (timestamp <= now) return { at: timestamp, handlerAt: now, source: safeSource,
      clock: safeSource === "steering-instruction" ? "inherited-instruction" : "event-monotonic" };
    const relative = timestamp - timeOrigin;
    if (safeSource !== "steering-instruction" && Number.isFinite(timeOrigin) && timeOrigin > 0 && relative > 0 && relative <= now) {
      return { at: relative, handlerAt: now, source: safeSource, clock: "event-epoch" };
    }
  }
  return { at: now, handlerAt: now, source: safeSource, clock: "handler-entry" };
}

type Environment = { now: () => number; frame: (callback: () => void) => number; cancel: (id: number) => void;
  visible: (element: HTMLElement) => boolean; listen: (callback: () => void) => () => void;
  longTasks?: (callback: (start: number, duration: number) => void) => (() => void) | null };

function replyVisible(element: HTMLElement): boolean {
  if (document.hidden || !element.isConnected || !element.textContent?.trim()) return false;
  let area = element.getBoundingClientRect();
  let left = Math.max(0, area.left), right = Math.min(window.innerWidth, area.right);
  let top = Math.max(0, area.top), bottom = Math.min(window.innerHeight, area.bottom);
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
    if (node !== element && /(auto|scroll|hidden|clip)/.test(style.overflow + style.overflowY + style.overflowX)) {
      area = node.getBoundingClientRect(); left = Math.max(left, area.left); right = Math.min(right, area.right);
      top = Math.max(top, area.top); bottom = Math.min(bottom, area.bottom);
    }
  }
  return right > left && bottom > top;
}
const browserEnvironment: Environment = {
  now: latencyNow, frame: callback => window.requestAnimationFrame(callback), cancel: id => window.cancelAnimationFrame(id),
  visible: replyVisible, listen(callback) {
    window.addEventListener("scroll", callback, true); window.addEventListener("resize", callback);
    document.addEventListener("visibilitychange", callback);
    return () => { window.removeEventListener("scroll", callback, true); window.removeEventListener("resize", callback); document.removeEventListener("visibilitychange", callback); };
  },
  longTasks(callback) {
    if (typeof PerformanceObserver === 'undefined' || !PerformanceObserver.supportedEntryTypes?.includes('longtask')) return null;
    const observer = new PerformanceObserver(list => {
      // No entry names, attribution URLs or script details enter diagnostics.
      for (const entry of list.getEntries()) callback(entry.startTime, entry.duration);
    });
    observer.observe({ type: 'longtask', buffered: false });
    return () => observer.disconnect();
  },
};

/** First text is only certified retrospectively for the final accepted revision.
 * Nonempty visible text is a timing signal, not a semantic-usefulness judgment.
 * Two animation frames give a paint opportunity; screenshots verify actual pixels.
 */
export class TurnLatencyTrace {
  private state: LatencySnapshot;
  private observer: { element: HTMLElement; revision: number; accepted: boolean } | null = null;
  private frame: number | null = null;
  private unlisten: (() => void) | null = null;
  private disposed = false;
  private reuseCandidate = false;
  private transport = new ContentGaps();
  private content = new Map<number, { parsed: ContentGaps; paint: ContentGaps; paintedUnits: number }>();
  private stopLongTasks: (() => void) | null = null;
  constructor(traceId: string, surface: LatencySurface, submittedAt: number, private publish: (snapshot: LatencySnapshot) => void,
    private environment: Environment = browserEnvironment, clientTurnId = traceId, clientAttempt = 1) {
    this.state = { trace_id: traceId, client_turn_id: clientTurnId, client_attempt: clientAttempt, surface, outcome: "running", submitted_at_monotonic_ms: submittedAt,
      marks_ms: {}, stages: [], instructions: [], revision: 0, candidate_visible_ms: {} };
    this.state.long_tasks = { supported: false, count: 0, total_ms: 0, max_ms: 0 };
    try {
      this.stopLongTasks = this.environment.longTasks?.((start, duration) => {
        try {
          if (this.finished
              || !Number.isFinite(start) || !Number.isFinite(duration) || duration < 0 || duration > 3_600_000) return;
          const overlap = Math.min(start + duration, this.environment.now()) - Math.max(start, this.state.submitted_at_monotonic_ms);
          if (!Number.isFinite(overlap) || overlap <= 0) return;
          const tasks = this.state.long_tasks!;
          tasks.count = Math.min(Number.MAX_SAFE_INTEGER, tasks.count + 1);
          tasks.total_ms = round(Math.min(Number.MAX_SAFE_INTEGER, tasks.total_ms + overlap));
          tasks.max_ms = Math.max(tasks.max_ms, round(overlap));
        } catch { /* Optional observer. */ }
      }) ?? null;
      this.state.long_tasks.supported = this.stopLongTasks !== null;
    } catch { /* Unsupported or blocked observers do not affect chat. */ }
    this.emit();
  }
  get snapshot(): LatencySnapshot {
    return JSON.parse(JSON.stringify({ ...this.state, browser_transport: this.transport.snapshot(),
      content: Object.fromEntries([...this.content].map(([revision, value]) => [String(revision), {
        parsed_delta: value.parsed.snapshot(), paint_opportunity: value.paint.snapshot(),
      }])) }));
  }
  get finished(): boolean { return this.disposed || this.state.outcome === "failed" || this.state.outcome === "cancelled" || this.state.accepted_reply_visible_ms !== undefined; }
  private elapsed(at = this.environment.now()): number { return round(Math.max(0, at - this.state.submitted_at_monotonic_ms)); }
  private emit() { if (!this.disposed) { try { this.publish(this.snapshot); } catch { /* diagnostics never interrupt a reply */ } } }
  private contentFor(revision: number) {
    if (!Number.isInteger(revision) || revision < 0 || revision > 16) return null;
    let value = this.content.get(revision);
    if (!value) { value = { parsed: new ContentGaps(), paint: new ContentGaps(), paintedUnits: 0 }; this.content.set(revision, value); }
    return value;
  }
  receivedChunk(bytes: number) {
    try { if (!this.finished && bytes > 0) this.transport.observe(bytes, this.elapsed()); } catch { /* Optional observer. */ }
  }
  parsedDelta(units: number, revision = this.state.revision) {
    try {
      if (!this.finished && Number.isSafeInteger(units) && units > 0) this.contentFor(revision)?.parsed.observe(units, this.elapsed());
    } catch { /* Optional observer. */ }
    // Do not serialize/publish the growing trace for every token. Numeric
    // summaries are emitted by existing stage, first-paint and terminal events.
  }
  recordStreamError(metadata: { retry_count?: unknown; rule_ids?: unknown }) {
    try {
      if (this.finished) return;
      this.state.stream_error = 1;
      this.state.incomplete_output = Number(Array.isArray(metadata.rule_ids) && metadata.rule_ids.includes('incomplete_output'));
      if (Number.isInteger(metadata.retry_count) && Number(metadata.retry_count) >= 0 && Number(metadata.retry_count) <= 1) {
        this.state.retry_count = Number(metadata.retry_count);
      }
      this.emit();
    } catch { /* Error details never become private-content diagnostics. */ }
  }
  inputTiming(input: LatencySubmission) {
    if (!inputSources.has(input.source) || !["event-monotonic", "event-epoch", "handler-entry", "inherited-instruction"].includes(input.clock)
        || !Number.isFinite(input.at) || !Number.isFinite(input.handlerAt) || input.at < 0 || input.handlerAt < input.at || input.handlerAt > Number.MAX_SAFE_INTEGER
        || Math.abs(input.at - this.state.submitted_at_monotonic_ms) > 0.001) return;
    this.state.input_source = input.source; this.state.input_clock = input.clock;
    this.state.input_handler_delay_ms = round(input.handlerAt - input.at); this.emit();
  }
  mark(name: Mark) { if (this.state.marks_ms[name] === undefined) { this.state.marks_ms[name] = this.elapsed(); this.emit(); } }
  stage(stage: string) {
    if (stages.has(stage) && this.state.stages.length < 64) { this.state.stages.push({ stage, at_ms: this.elapsed() }); this.emit(); }
  }
  instruction(sequence: number, submittedAt: number) {
    if (!Number.isInteger(sequence) || sequence < 1 || sequence > 16 || this.state.instructions.some(item => item.sequence === sequence)) return;
    this.state.instructions.push({ sequence, submitted_ms: this.elapsed(submittedAt) }); this.emit();
  }
  instructionTime(sequence: number): number | undefined {
    const item = this.state.instructions.find(item => item.sequence === sequence);
    return item ? this.state.submitted_at_monotonic_ms + item.submitted_ms : undefined;
  }
  revision(revision: number) {
    if (Number.isInteger(revision) && revision >= this.state.revision && revision <= 16) {
      this.state.revision = revision; this.stopObserving(); this.emit();
    }
  }
  requestId(id: string | null) { if (id && safeId.test(id)) { this.state.http_request_id = id; this.emit(); } }
  serverTiming(header: string | null) {
    // Only our numeric proxy stages are public diagnostics; discard descriptions,
    // unknown names and malformed/oversized headers rather than echoing them.
    if (!header || header.length > 4096) return;
    const values: Record<string, number> = {};
    for (const entry of header.split(",")) {
      const match = /^\s*([a-z_]+)\s*;\s*dur=(\d+(?:\.\d+)?)\s*$/.exec(entry);
      if (!match || !proxyStages.has(match[1]) || values[match[1]] !== undefined) continue;
      const duration = Number(match[2]);
      if (Number.isFinite(duration) && duration <= 3_600_000) values[match[1]] = round(duration);
    }
    if (Object.keys(values).length) { this.state.proxy_ms = values; this.emit(); }
  }
  accept(revision: number, metadata: { requestId?: string; buffered?: boolean; quality?: string; retries?: number; performance?: Record<string, number> }, reuseCandidate: boolean) {
    // A Stop/failure is never turned into a successful latency sample by a late receipt.
    if (this.disposed || this.state.outcome === "cancelled" || this.state.outcome === "failed") return;
    this.state.outcome = "accepted"; this.state.accepted_revision = revision;
    this.reuseCandidate = reuseCandidate;
    if (metadata.requestId && safeId.test(metadata.requestId)) this.state.accepted_request_id = metadata.requestId;
    this.state.buffered = metadata.buffered;
    if (metadata.quality && ["accepted", "corrected", "unchecked", "fallback"].includes(metadata.quality)) this.state.quality_status = metadata.quality;
    if (Number.isInteger(metadata.retries) && metadata.retries! >= 0 && metadata.retries! <= 1) this.state.retry_count = metadata.retries;
    const milliseconds: Record<string, number> = {};
    for (const [key, value] of Object.entries(metadata.performance ?? {})) {
      if (Object.keys(milliseconds).length >= MAX_BACKEND_MS_METRICS) break;
      if (knownBackendMilliseconds(key) && Number.isFinite(value) && value >= 0 && value <= 3_600_000) {
        milliseconds[key] = value;
      }
    }
    this.state.backend_ms = milliseconds;
    const metrics: Record<string, number> = {};
    for (const [key, value] of Object.entries(metadata.performance ?? {})) {
      if (Object.keys(metrics).length >= MAX_BACKEND_CONTENT_METRICS) break;
      if (backendMetric.test(key) && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER
          && (key.endsWith('_ms') ? value <= 3_600_000 : Number.isSafeInteger(value))
          && (!backendMetricFlag.test(key) || value === 0 || value === 1)) metrics[key] = value;
    }
    if (Object.keys(metrics).length) this.state.backend_metrics = metrics;
    const instruction = this.state.instructions.filter(item => item.sequence <= revision).at(-1);
    if (instruction) this.state.accepted_latest_instruction_ms = instruction.submitted_ms;
    this.mark("accepted_received"); this.certify(); this.emit();
  }
  private certify() {
    if (this.state.outcome !== "accepted" || this.state.accepted_revision === undefined) return;
    const candidate = this.reuseCandidate ? this.state.candidate_visible_ms[String(this.state.accepted_revision)] : undefined;
    const first = candidate ?? this.state.accepted_reply_visible_ms;
    if (first !== undefined) {
      this.state.first_accepted_answer_text_visible_ms = first;
      if (this.state.accepted_latest_instruction_ms !== undefined && first >= this.state.accepted_latest_instruction_ms) {
        this.state.latest_instruction_to_first_accepted_text_ms = round(first - this.state.accepted_latest_instruction_ms);
      }
    }
  }
  observe(element: HTMLElement, revision: number, accepted: boolean) {
    try {
      if (this.finished || !Number.isInteger(revision) || revision < 0 || revision > 16) return;
      this.observer = { element, revision, accepted };
      if (!this.unlisten) this.unlisten = this.environment.listen(() => this.schedule());
      this.schedule();
    } catch { this.stopObserving(); this.finishLongTasks(); }
  }
  private schedule() {
    if (this.frame !== null || !this.observer || this.finished) return;
    this.frame = this.safeFrame(() => {
      this.frame = this.safeFrame(() => {
        this.frame = null;
        const target = this.observer;
        if (!target || this.finished || !this.environment.visible(target.element)) return;
        try {
          const units = target.element.textContent?.length;
          const value = this.contentFor(target.revision);
          if (value && units !== undefined && units > value.paintedUnits) {
            value.paint.observe(units - value.paintedUnits, this.elapsed()); value.paintedUnits = units;
          }
        } catch { /* Keep first accepted-paint certification independent. */ }
        if (target.accepted && this.state.outcome === "accepted" && target.revision === this.state.accepted_revision) {
          this.state.accepted_reply_visible_ms = this.elapsed(); this.certify(); this.stopObserving(); this.finishLongTasks(); this.emit();
        } else if (!target.accepted && target.revision === this.state.revision) {
          const first = this.state.candidate_visible_ms[String(target.revision)] === undefined;
          this.state.candidate_visible_ms[String(target.revision)] ??= this.elapsed(); this.certify();
          // Subsequent React commits schedule another paint opportunity. There
          // is no perpetual animation-frame polling loop or per-token publish.
          if (first) this.emit();
        }
      });
    });
  }
  private safeFrame(callback: () => void): number | null {
    try { return this.environment.frame(() => { try { callback(); } catch { this.stopObserving(); this.finishLongTasks(); } }); }
    catch { this.stopObserving(); this.finishLongTasks(); return null; }
  }
  end(outcome: "failed" | "cancelled") {
    if (this.state.outcome !== "accepted") this.state.outcome = outcome;
    this.stopObserving(); this.finishLongTasks(); this.emit();
  }
  dispose() { this.stopObserving(); this.finishLongTasks(); this.disposed = true; }
  private finishLongTasks() { try { this.stopLongTasks?.(); } catch { /* Optional observer. */ } this.stopLongTasks = null; }
  private stopObserving() {
    const frame = this.frame, unlisten = this.unlisten;
    this.frame = null; this.observer = null; this.unlisten = null;
    try { if (frame !== null) this.environment.cancel(frame); } catch { /* Optional observer. */ }
    try { unlisten?.(); } catch { /* Optional observer. */ }
  }
}

const records = new Map<string, LatencySnapshot>();
const traces = new Map<string, TurnLatencyTrace>();
const subscribers = new Set<() => void>();
const enabled = () => typeof window !== "undefined" && new URLSearchParams(window.location.search).get("latency_trace") === "1";
function publish(snapshot: LatencySnapshot) {
  records.set(snapshot.trace_id, snapshot);
  while (records.size > 32) { const id = records.keys().next().value!; records.delete(id); traces.get(id)?.dispose(); traces.delete(id); }
  for (const listener of subscribers) listener();
  try { window.dispatchEvent(new CustomEvent("rorodj:latency", { detail: snapshot })); } catch { /* optional observer */ }
}
export function startTurnLatencyTrace(turnId: string, surface: LatencySurface, submittedAt = latencyNow()): TurnLatencyTrace | null {
  if (!enabled() || !safeId.test(turnId)) return null;
  const traceId = crypto.randomUUID();
  const attempt = [...records.values()].filter(record => record.client_turn_id === turnId).length + 1;
  const trace = new TurnLatencyTrace(traceId, surface, submittedAt, publish, browserEnvironment, turnId, attempt);
  traces.set(traceId, trace); return trace;
}
export function clearLatencyTraces() {
  for (const trace of traces.values()) trace.dispose();
  traces.clear(); records.clear(); for (const listener of subscribers) listener();
}
export function attachLatencyTraceContainer(element: HTMLElement | null): () => void {
  if (!element || !enabled()) return () => {};
  const update = () => element.setAttribute("data-rorodj-latency", JSON.stringify([...records.values()]));
  subscribers.add(update); update();
  return () => { subscribers.delete(update); element.removeAttribute("data-rorodj-latency"); };
}
