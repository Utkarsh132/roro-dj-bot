import type { ChatResponse, TurnInstruction } from "./types";

export type TurnSnapshot = { revision: number; instructions: TurnInstruction[] };
export type InstructionResult = TurnSnapshot & { status: "updating" | "completed"; response?: ChatResponse };
export type SteeringEvent = TurnSnapshot & { type: "turn" | "reset"; client_turn_id?: string; message?: string };

export function instructionText(original: string, instructions: readonly TurnInstruction[]): string {
  return original + instructions.map((item, index) => `\n\nAdditional instruction ${index + 1}:\n${item.text}`).join("");
}

/** Ordered, bounded, in-memory delivery. A failed request keeps its original ID.
 * The stream is authoritative for completion; a late instruction is returned to
 * its caller as a follow-up rather than silently credited to the saved answer.
 */
export class SteeringQueue {
  readonly submitted: TurnInstruction[];
  acknowledged: TurnInstruction[];
  revision: number;
  ready = false;
  failed = false;
  ended = false;
  completedResponse?: ChatResponse;
  private flight: Promise<void> | null = null;
  private request: AbortController | null = null;

  constructor(readonly original: string, initial: TurnInstruction[], private readonly callbacks: {
    send: (instruction: TurnInstruction, afterSequence: number, signal: AbortSignal) => Promise<InstructionResult>;
    change: () => void;
    acknowledged: () => void;
    failure: (error: unknown) => void;
    completed: (response: ChatResponse) => void;
  }) {
    this.submitted = initial.map(item => ({ ...item }));
    this.acknowledged = initial.map(item => ({ ...item }));
    this.revision = initial.length;
  }

  get pending(): TurnInstruction[] {
    const ids = new Set(this.acknowledged.map(item => item.id));
    return this.submitted.filter(item => !ids.has(item.id));
  }

  add(text: string, id = crypto.randomUUID()): void {
    if (this.ended) throw new Error("This answer has finished. Send your instruction as a follow-up.");
    const trimmed = text.trim();
    if (!trimmed) return;
    const existing = this.submitted.find(item => item.id === id);
    if (existing) {
      if (existing.text !== trimmed) throw new Error("An instruction ID cannot be reused for different text.");
      this.retry(); return;
    }
    if (this.submitted.length >= 16) throw new Error("This answer can accept up to 16 additional instructions.");
    if (this.original.length + this.submitted.reduce((sum, item) => sum + item.text.length, 0) + trimmed.length > 8000) {
      throw new Error("The request and its instructions must total 8,000 characters or fewer. Your text is still in the composer.");
    }
    this.submitted.push({ id, text: trimmed });
    this.callbacks.change();
    void this.flush();
  }

  receive(snapshot: TurnSnapshot): boolean {
    if (this.ended || snapshot.revision < this.revision) return false;
    this.ready = true;
    this.revision = snapshot.revision;
    this.acknowledged = snapshot.instructions.map(item => ({ ...item }));
    this.callbacks.change();
    void this.flush();
    return true;
  }

  retry(): void {
    if (this.ended) return;
    this.failed = false;
    this.callbacks.change();
    void this.flush();
  }

  finish(response: ChatResponse): TurnInstruction[] {
    this.completedResponse = response;
    this.ended = true;
    this.request?.abort();
    const acceptedIds = new Set((response.instructions ?? []).map(item => item.id));
    return this.submitted.filter(item => !acceptedIds.has(item.id));
  }

  stop(): void {
    this.ended = true;
    this.request?.abort();
  }

  private async flush(): Promise<void> {
    if (this.flight || !this.ready || this.failed || this.ended || this.completedResponse || !this.pending.length) return;
    const run = async () => {
      while (!this.ended && !this.failed && this.pending.length) {
        const next = this.pending[0];
        const current = new AbortController();
        this.request = current;
        try {
          const result = await this.callbacks.send(next, this.acknowledged.length, current.signal);
          if (this.ended) return;
          if (result.status === "completed") {
            if (!result.response) throw new Error("The saved answer could not be restored. Your instruction is retained.");
            this.completedResponse = result.response;
            this.callbacks.completed(result.response);
            return;
          }
          if (!result.instructions.some(item => item.id === next.id && item.text === next.text)) {
            throw new Error("The update was not acknowledged. Retry the retained instruction.");
          }
          // A reset may beat the HTTP acknowledgement. Never roll its newer
          // revision back when an earlier delivery response arrives late.
          if (result.revision >= this.revision) {
            this.revision = result.revision;
            this.acknowledged = result.instructions.map(item => ({ ...item }));
            this.callbacks.acknowledged();
            this.callbacks.change();
          }
        } catch (error) {
          if (this.ended) return;
          this.failed = true;
          this.callbacks.change();
          this.callbacks.failure(error);
        } finally {
          if (this.request === current) this.request = null;
        }
      }
    };
    this.flight = run();
    try { await this.flight; }
    finally { this.flight = null; }
  }
}

/** Ephemeral recovery only: no localStorage, sessionStorage or cross-account fallback. */
export class PrivateDraftMemory<T> {
  private readonly entries = new Map<string, { owner: string; session: string; value: T }>();
  private generation = 0;
  private currentOwner: string | null = null;
  get epoch(): number { return this.generation; }
  clear(): void { this.entries.clear(); this.currentOwner = null; this.generation += 1; }
  // Called only with the website/API-verified immutable identity. This stores
  // no credential and grants no access; it retires another account's drafts.
  useOwner(owner: string): void {
    if (this.currentOwner !== null && this.currentOwner !== owner) this.clear();
    this.currentOwner = owner;
  }
  constructor(private readonly capacity = 3) {
    if (!Number.isInteger(capacity) || capacity < 1) throw new Error("A positive draft capacity is required.");
  }
  get(owner: string, session: string): T | undefined { return this.entries.get(JSON.stringify([owner, session]))?.value; }
  has(owner: string, session: string): boolean { return this.entries.has(JSON.stringify([owner, session])); }
  put(owner: string, session: string, value: T | null, epoch = this.generation): void {
    // Logout can unmount a panel after clear(). Its stale cleanup must not
    // repopulate text or retained audio File references into this map.
    if (epoch !== this.generation) return;
    const key = JSON.stringify([owner, session]);
    this.entries.delete(key);
    if (value === null) return;
    this.entries.set(key, { owner, session, value });
    while (this.entries.size > this.capacity) this.entries.delete(this.entries.keys().next().value!);
  }
  latest(owner: string): string | null {
    for (const entry of [...this.entries.values()].reverse()) if (entry.owner === owner) return entry.session;
    return null;
  }
}
