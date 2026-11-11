import type { TurnInstruction } from "./types";

/** Public failure metadata only. Never contains an answer, prompt or transcript. */
export class ResponseFailure extends Error {
  readonly incomplete: boolean;
  readonly budgetExpired: boolean;
  constructor(message: string, details: unknown) {
    super(message); this.name = "ResponseFailure";
    const value = details && typeof details === "object" ? details as Record<string, unknown> : {};
    this.budgetExpired = value.code === "request_timeout";
    const recovery = value.recovery && typeof value.recovery === "object" ? value.recovery as Record<string, unknown> : {};
    this.incomplete = value.code === "response_constraint_failed" && Array.isArray(value.rule_ids)
      && value.rule_ids.includes("incomplete_output") && recovery.kind === "compact_retry"
      && recovery.requires_user_action === true && recovery.saved === false && recovery.preserves_requirements === true;
  }
}

type RecoverableTurn = { turnId: string; text: string; instructions: TurnInstruction[]; incomplete?: boolean; budgetExpired?: boolean };
export const COMPACT_RETRY_INSTRUCTION = "Finish the original task completely in a compact answer. Keep every explicit count, exclusion, required fact and supplied instruction. Omit optional commentary; do not shorten or drop required creative text.";
export function canCompactRetry(draft: RecoverableTurn): boolean {
  return draft.incomplete === true && draft.budgetExpired !== true && draft.instructions.length < 16
    && draft.text.length + draft.instructions.reduce((size, item) => size + item.text.length, 0) + COMPACT_RETRY_INSTRUCTION.length <= 8000;
}

/** Only a user click calls this. A new logical turn receives normal quotas. */
export function compactRetry<T extends RecoverableTurn>(draft: T, id: () => string = () => crypto.randomUUID()): T | null {
  if (!canCompactRetry(draft)) return null;
  return { ...draft, turnId: id(), incomplete: false, budgetExpired: false,
    instructions: [...draft.instructions.map(item => ({ ...item })), { id: id(), text: COMPACT_RETRY_INSTRUCTION }] };
}

/** Explicit new work after expiry; same-ID replay remains a separate action. */
export function restartBudgetedRequest<T extends RecoverableTurn>(draft: T, id: () => string = () => crypto.randomUUID()): T | null {
  if (draft.budgetExpired !== true) return null;
  const nextId = id();
  if (!nextId || nextId === draft.turnId) return null;
  return { ...draft, turnId: nextId, incomplete: false, budgetExpired: false,
    instructions: draft.instructions.map(item => ({ ...item })) };
}

// Re-enable only after real microphone accuracy and device acceptance pass.
// File transcription is separately excluded until intended-host/device checks pass.
export const RECORDER_RELEASE_ENABLED = false;
export const FILE_TRANSCRIPTION_RELEASE_ENABLED = false;
