/** Bounded numeric summaries retain no text, credentials or account IDs.
 * NDJSON parsing uses only a bounded ephemeral frame buffer, never a content log.
 * Times supplied to a collector must share one local monotonic origin. Content
 * lengths are JavaScript UTF-16 units, not graphemes or provider token counts.
 */
export type GapSummary = {
  count: number; units: number; first_ms: number | null; last_ms: number | null;
  max_gap_ms: number; p95_gap_ms: number; sampled_gaps: number; dropped_gaps: number;
  p95_exact: number; observation_failures: number;
};
const rounded = (value: number) => Math.round(value * 1000) / 1000;
const add = (left: number, right: number) => Math.min(Number.MAX_SAFE_INTEGER, left + right);

export class ContentGaps {
  private count = 0;
  private units = 0;
  private first: number | null = null;
  private last: number | null = null;
  private maximum = 0;
  private gaps: number[] = [];
  private dropped = 0;
  private failures = 0;
  constructor(private readonly limit = 4096) {}
  observe(units: number, at: number): void {
    // A broken clock/observer must not change private delivery. Regressing
    // clocks are ignored rather than converted into an artificial zero gap.
    try {
      if (!Number.isSafeInteger(units) || units < 0 || !Number.isFinite(at) || at < 0
          || at > Number.MAX_SAFE_INTEGER || this.last !== null && at < this.last) { this.failures = add(this.failures, 1); return; }
      if (this.last !== null) {
        const gap = at - this.last;
        this.maximum = Math.max(this.maximum, gap);
        if (this.gaps.length < Math.min(4096, Math.max(0, this.limit))) this.gaps.push(gap);
        else this.dropped = add(this.dropped, 1);
      }
      this.first ??= at; this.last = at;
      this.count = add(this.count, 1); this.units = add(this.units, units);
    } catch { this.failures = add(this.failures, 1); }
  }
  snapshot(): GapSummary {
    const sorted = [...this.gaps].sort((a, b) => a - b);
    return { count: this.count, units: this.units,
      first_ms: this.first === null ? null : rounded(this.first), last_ms: this.last === null ? null : rounded(this.last),
      max_gap_ms: rounded(this.maximum), p95_gap_ms: sorted.length ? rounded(sorted[Math.ceil(sorted.length * .95)-1]) : 0,
      sampled_gaps: sorted.length, dropped_gaps: this.dropped,
      p95_exact: Number(this.dropped === 0 && this.failures === 0), observation_failures: this.failures };
  }
}

export type NdjsonSummary = {
  revisions: Record<string, GapSummary>; frames: number; malformed_frames: number;
  oversized_frames: number; incomplete_frames: number; observation_limited: number;
  terminal_done: number; terminal_error: number; last_revision: number;
  retry_count?: number; buffered?: number; client_turn_id?: string;
  incomplete_output?: number;
};
const safeId = /^(?:[a-f\d]{32}|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})$/i;
/** Diagnostic NDJSON parsing has a separate bound and never governs forwarding.
 * Arbitrary transport chunks are not called content: only parsed delta.text is.
 */
export class NdjsonContentObservation {
  private readonly decoder = new TextDecoder();
  private readonly revisions = new Map<number, ContentGaps>();
  private pending = '';
  private skipping = false;
  private bytes = 0;
  private lastAt = 0;
  private complete = false;
  private value: Omit<NdjsonSummary, 'revisions'> = { frames: 0, malformed_frames: 0,
    oversized_frames: 0, incomplete_frames: 0, observation_limited: 0,
    terminal_done: 0, terminal_error: 0, last_revision: 0 };
  receive(input: Uint8Array, at: number): void {
    try {
      if (this.complete || this.value.observation_limited || !Number.isFinite(at) || at < this.lastAt) return;
      this.lastAt = at;
      const remaining = Math.max(0, 2 * 1024 * 1024 - this.bytes);
      const observed = input.subarray(0, remaining);
      for (let offset = 0; offset < observed.byteLength; offset += 16384) {
        this.feed(this.decoder.decode(observed.subarray(offset, offset + 16384), { stream: true }), at);
      }
      this.bytes += observed.byteLength;
      if (observed.byteLength !== input.byteLength) { this.value.observation_limited = 1; this.pending = ''; }
    } catch { this.value.observation_limited = 1; this.pending = ''; }
  }
  private feed(text: string, at: number): void {
    let start = 0;
    for (let end = text.indexOf('\n'); end !== -1; end = text.indexOf('\n', start)) {
      this.append(text.slice(start, end));
      if (!this.skipping) this.frame(this.pending, at);
      this.pending = ''; this.skipping = false; start = end + 1;
    }
    this.append(text.slice(start));
  }
  private append(text: string): void {
    if (this.skipping) return;
    if (this.pending.length + text.length > 65536) {
      this.value.oversized_frames = add(this.value.oversized_frames, 1);
      this.pending = ''; this.skipping = true;
    } else this.pending += text;
  }
  private frame(line: string, at: number): boolean {
    if (!line.trim()) return true;
    if (this.value.frames >= 8192) { this.value.observation_limited = 1; return true; }
    this.value.frames++;
    try {
      const frame = JSON.parse(line);
      if (!frame || typeof frame !== 'object') return true;
      const revision = frame.revision === undefined ? this.value.last_revision
        : Number.isInteger(frame.revision) && frame.revision >= 0 && frame.revision <= 16 ? frame.revision : null;
      if (frame.type === 'turn' || frame.type === 'reset') {
        if (revision !== null) this.value.last_revision = Math.max(this.value.last_revision, revision);
        if (frame.type === 'turn' && typeof frame.client_turn_id === 'string' && safeId.test(frame.client_turn_id)) {
          this.value.client_turn_id = frame.client_turn_id;
        }
      }
      if (revision !== null && frame.type === 'delta' && typeof frame.text === 'string' && frame.text.length) {
        let gaps = this.revisions.get(revision);
        if (!gaps) { gaps = new ContentGaps(); this.revisions.set(revision, gaps); }
        gaps.observe(frame.text.length, at);
      }
      if (frame.type === 'done') {
        this.value.terminal_done = 1;
        const quality = frame.response?.quality;
        if (Number.isInteger(quality?.retry_count) && quality.retry_count >= 0 && quality.retry_count <= 1) this.value.retry_count = quality.retry_count;
        if (typeof quality?.buffered === 'boolean') this.value.buffered = Number(quality.buffered);
      }
      if (frame.type === 'error' || frame.type === 'auth_error') {
        this.value.terminal_error = 1;
        if (Number.isInteger(frame.retry_count) && frame.retry_count >= 0 && frame.retry_count <= 1) this.value.retry_count = frame.retry_count;
        this.value.incomplete_output = Number(Array.isArray(frame.rule_ids) && frame.rule_ids.includes('incomplete_output'));
      }
      return true;
    } catch { this.value.malformed_frames = add(this.value.malformed_frames, 1); return false; }
  }
  finish(): void {
    if (this.complete) return;
    try {
      if (!this.value.observation_limited) {
        this.append(this.decoder.decode());
        if (this.skipping || this.pending.trim() && !this.frame(this.pending, this.lastAt)) this.value.incomplete_frames = 1;
      }
    } catch { this.value.observation_limited = 1; }
    this.pending = ''; this.complete = true;
  }
  snapshot(): NdjsonSummary {
    return { ...this.value, revisions: Object.fromEntries([...this.revisions].map(([revision, gaps]) => [String(revision), gaps.snapshot()])) };
  }
}
