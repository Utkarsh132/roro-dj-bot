import { SPEECH_AUTH_RESET_EVENT, type SpeechReference, type SpeechVoice, type SpeechManifest, type SpeechStatus } from "./speechOutput";
import { ResponseFailure } from "./responseRecovery";
import { voiceFilename, type VoiceAvailability, type VoiceTranscript } from "./voiceInput";
import { clearLatencyTraces, type TurnLatencyTrace } from "./latencyTrace";
import type { InstructionResult, SteeringEvent } from "./steering";
import type { AudioAnalysis, ChatResponse, CreativeRole, StudioContext, TurnInstruction } from "./types";

export const API_URL = "/api/dj-bot";

export type AuthUser = { id: string; username: string };
export type AuthSession = { user: AuthUser; expires_at: string; csrf_token: string | null; access_token: null };
export type SessionSummary = { id: string; role: CreativeRole; created_at: string; updated_at: string; message_count: number };
export const AUTH_EXPIRED_EVENT = "rorodj:auth-expired";
export const AUTH_UNAVAILABLE_EVENT = "rorodj:auth-unavailable";
export const COPILOT_UNAVAILABLE_EVENT = "rorodj:copilot-unavailable";
export class CopilotAccessError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = "CopilotAccessError"; }
}
export class AuthenticationError extends Error {
  constructor(message = "Sign in again to continue") { super(message); this.name = "AuthenticationError"; }
}
export class AuthenticationVerificationUnavailableError extends Error {
  constructor(message = "Website access could not be verified. Your draft is retained; check your session and retry.") {
    super(message); this.name = "AuthenticationVerificationUnavailableError";
  }
}

// Website cookie authentication and CSRF state stay in memory. No account credentials,
// access tokens, CSRF tokens or conversation references enter browser storage.
let csrfToken: string | null = null;
let identityId: string | null = null;
let authGeneration = 0;
let verificationUnavailable = false;
let copilotAccessError: CopilotAccessError | null = null;
const requests = new Set<AbortController>();
function requireSafeTransport(): void {
  const url = new URL(API_URL, window.location.origin);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) {
    throw new Error("A trusted HTTPS API address is required to sign in.");
  }
}
export function abortPrivateRequests(): void {
  authGeneration += 1;
  for (const controller of requests) controller.abort();
  requests.clear();
}
export function clearAuthentication(): void { if (typeof window !== "undefined") window.dispatchEvent(new Event(SPEECH_AUTH_RESET_EVENT)); clearLatencyTraces(); abortPrivateRequests(); csrfToken = null; identityId = null; verificationUnavailable = false; copilotAccessError = null; }
function websiteCsrf(): string | null {
  const value = document.cookie.match(/(?:^|;\s*)roro_csrf=([^;]*)/)?.[1];
  if (!value) return null;
  try { return decodeURIComponent(value); } catch { return null; }
}
export function websiteSessionChanged(): boolean { return csrfToken !== null && websiteCsrf() !== csrfToken; }
function authenticationExpired(): never {
  clearAuthentication();
  if (typeof window !== "undefined") window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
  throw new AuthenticationError();
}
function authenticationUnavailable(): never {
  // Retain identity and drafts, but cancel private work and require a fresh
  // authority check before another operation. Cached identity grants no access.
  verificationUnavailable = true;
  abortPrivateRequests();
  window.dispatchEvent(new Event(AUTH_UNAVAILABLE_EVENT));
  throw new AuthenticationVerificationUnavailableError();
}
const authCodes = new Set(["auth_required", "auth_expired", "auth_error", "UNAUTHENTICATED"]);
const copilotCodes = new Set(["copilot_disabled", "beta_not_approved", "website_login_required"]);
function copilotUnavailable(code: string, message: string): never {
  copilotAccessError = new CopilotAccessError(code, message);
  abortPrivateRequests();
  window.dispatchEvent(new CustomEvent(COPILOT_UNAVAILABLE_EVENT, { detail: message }));
  throw copilotAccessError;
}
async function parseResponse<T>(response: Response, checkCurrent: () => void = () => {}): Promise<T> {
  if (!response.ok) {
    const error = await response.json().catch(() => ({ detail: "Request failed" }));
    checkCurrent();
    if (copilotCodes.has(error.code)) copilotUnavailable(error.code, error.detail || "Copilot access is unavailable; your website account and draft are retained.");
    if ((error.code ?? error.error?.code) === "auth_unavailable") authenticationUnavailable();
    if (response.status === 401 || authCodes.has(error.code ?? error.error?.code)) authenticationExpired();
    throw new ResponseFailure(typeof error.detail === "string" ? error.detail : typeof error.error?.message === "string" ? error.error.message : "Request failed", error);
  }
  return response.json() as Promise<T>;
}

async function privateRequest<T>(path: string, options: RequestInit,
  consume?: (response: Response, checkCurrent: () => void) => Promise<T>, timing?: { trace: TurnLatencyTrace | null; kind: "chat" | "audio" }): Promise<T> {
  requireSafeTransport();
  if (!csrfToken) throw new AuthenticationError();
  // A website sign-out or account switch must invalidate this workspace before
  // its next request, even if the old tab has not received an auth event yet.
  if (websiteSessionChanged()) authenticationExpired();
  if (verificationUnavailable) throw new AuthenticationVerificationUnavailableError();
  if (copilotAccessError) throw copilotAccessError;
  const generation = authGeneration;
  const controller = new AbortController();
  const sourceSignal = options.signal;
  const abort = () => controller.abort();
  sourceSignal?.addEventListener("abort", abort, { once: true });
  if (sourceSignal?.aborted) controller.abort();
  requests.add(controller);
  const headers = new Headers(options.headers);
  const checkCurrent = () => {
    if (controller.signal.aborted || generation !== authGeneration) throw new DOMException("Request cancelled", "AbortError");
  };
  if (options.method && !["GET", "HEAD", "OPTIONS"].includes(options.method.toUpperCase())) {
    headers.set("x-roro-csrf", csrfToken);
  }
  try {
    timing?.trace?.mark(timing.kind === "chat" ? "chat_request_dispatch" : "audio_request_dispatch");
    const response = await fetch(`${API_URL}${path}`, { ...options, credentials: "include", headers, signal: controller.signal });
    timing?.trace?.mark(timing.kind === "chat" ? "chat_response_headers" : "audio_response_headers");
    if (timing?.kind === "chat") {
      timing.trace?.requestId(response.headers.get("X-Roro-Request-ID"));
      timing.trace?.serverTiming(response.headers.get("Server-Timing"));
    }
    checkCurrent();
    const result = await (consume ? consume(response, checkCurrent) : parseResponse<T>(response, checkCurrent));
    checkCurrent();
    return result;
  } finally {
    sourceSignal?.removeEventListener("abort", abort);
    requests.delete(controller);
  }
}

export async function currentUser(signal?: AbortSignal): Promise<AuthSession | null> {
  requireSafeTransport();
  if (websiteSessionChanged()) clearAuthentication();
  const generation = authGeneration;
  let response: Response;
  try { response = await fetch(`${API_URL}/api/v1/auth/me`, { credentials: "include", signal }); }
  catch (reason) {
    if (signal?.aborted || generation !== authGeneration) throw new DOMException("Request cancelled", "AbortError");
    if (reason instanceof DOMException && reason.name === "AbortError") throw reason;
    authenticationUnavailable();
  }
  if (generation !== authGeneration || signal?.aborted) throw new DOMException("Request cancelled", "AbortError");
  if (response.status === 401) { clearAuthentication(); return null; }
  // A failed check (including a rate limit or backend outage) says nothing
  // about expiry. Preserve the workspace and stop private requests until retry.
  if (!response.ok) {
    const error = await response.clone().json().catch(() => ({}));
    if (copilotCodes.has(error.code)) copilotUnavailable(error.code, error.detail || "Copilot access is unavailable; your website account and draft are retained.");
    authenticationUnavailable();
  }
  let session: AuthSession;
  try {
    session = await parseResponse<AuthSession>(response, () => {
      if (generation !== authGeneration || signal?.aborted) throw new DOMException("Request cancelled", "AbortError");
    });
    if (!session || typeof session.user?.id !== "string" || typeof session.user?.username !== "string"
        || typeof session.expires_at !== "string") authenticationUnavailable();
  } catch (reason) {
    if (signal?.aborted || generation !== authGeneration || reason instanceof AuthenticationVerificationUnavailableError) throw reason;
    authenticationUnavailable();
  }
  if (generation !== authGeneration || signal?.aborted) throw new DOMException("Request cancelled", "AbortError");
  const token = websiteCsrf();
  if (!token) { clearAuthentication(); throw new AuthenticationError("Refresh RORO to verify your website session."); }
  if (identityId && identityId !== session.user.id) clearAuthentication();
  identityId = session.user.id;
  csrfToken = token;
  verificationUnavailable = false;
  copilotAccessError = null;
  return session;
}
export async function logout(): Promise<void> {
  requireSafeTransport();
  const token = websiteCsrf();
  clearAuthentication();
  // Capture the current CSRF token before clearing UI and aborting private work.
  // This revocation request is deliberately independent of a chat controller.
  const response = await fetch(`${window.location.origin}/api/auth/signout`, {
    method: "POST", credentials: "include", headers: token ? { "x-roro-csrf": token } : {},
  });
  if (!response.ok) throw new Error("Sign-out could not be confirmed. Reconnect and retry sign out.");
}

export async function sendChat(sessionId: string, role: CreativeRole, message: string,
  signal?: AbortSignal, studio?: StudioContext | null, clientTurnId: string = crypto.randomUUID(), audioAnalysisId?: string | null): Promise<ChatResponse> {
  return privateRequest("/api/v1/chat", { method: "POST", signal, headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ session_id: sessionId, role, message, studio: studio ? { ...studio, metrics: null } : null, client_turn_id: clientTurnId, audio_analysis_id: audioAnalysisId ?? null }) });
}

export async function streamChat(sessionId: string, role: CreativeRole, message: string,
  onDelta: (text: string, revision?: number) => void, signal?: AbortSignal, studio?: StudioContext | null,
  onProgress?: (stage: string) => void, clientTurnId: string = crypto.randomUUID(), audioAnalysisId?: string | null, steering?: { instructions?: TurnInstruction[]; onTurn?: (event: SteeringEvent) => void; onReset?: (event: SteeringEvent) => void }, timing?: TurnLatencyTrace | null): Promise<ChatResponse> {
  return privateRequest("/api/v1/chat/stream", {
    method: "POST", signal, headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ session_id: sessionId, role, message, studio: studio ? { ...studio, metrics: null } : null, client_turn_id: clientTurnId, audio_analysis_id: audioAnalysisId ?? null, ...(steering ? { steerable: true, instructions: steering.instructions ?? [] } : {}) }),
  }, async (response, checkCurrent) => {
    if (!response.ok) return parseResponse<ChatResponse>(response, checkCurrent);
    if (!response.body) throw new Error("Streaming is unavailable.");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = "";
    let result: ChatResponse | undefined;
    const consume = (line: string) => {
      checkCurrent();
      if (!line.trim()) return;
      const event = JSON.parse(line);
      try { if (event.type === "error" || event.type === "auth_error") timing?.recordStreamError(event); } catch { /* Optional diagnostics. */ }
      if (event.code === "auth_unavailable") authenticationUnavailable();
      if (event.type === "auth_error" || authCodes.has(event.code)) authenticationExpired();
      if (event.type === "error" && copilotCodes.has(event.code)) copilotUnavailable(event.code, event.message);
      if (event.type === "turn") steering?.onTurn?.(event);
      if (event.type === "reset") steering?.onReset?.(event);
      if (event.type === "status") { timing?.stage(event.stage); onProgress?.(event.stage); }
      if (event.type === "delta") {
        try { if (typeof event.text === "string") timing?.parsedDelta(event.text.length, event.revision); } catch { /* Optional diagnostics. */ }
        if (typeof event.text === "string" && event.text.trim()) timing?.mark("chat_first_delta"); onDelta(event.text, event.revision);
      }
      if (event.type === "done") { timing?.mark("chat_done_event"); result = event.response; }
      if (event.type === "error") throw new ResponseFailure(typeof event.message === "string" ? event.message : "The answer could not be completed.", event);
    };
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (value?.byteLength) {
          try { timing?.receivedChunk(value.byteLength); } catch { /* Optional diagnostics. */ }
          timing?.mark("chat_first_chunk");
        }
        pending += decoder.decode(value, { stream: !done });
        const lines = pending.split("\n");
        pending = lines.pop() || "";
        lines.forEach(consume);
        if (done) break;
      }
      consume(pending);
      if (!result) throw new Error("Reply was interrupted before it could be saved. Please retry.");
      timing?.mark("chat_stream_closed");
      return result;
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }, { trace: timing ?? null, kind: "chat" });
}

export type StoredSession = { profile: ChatResponse["profile"]; messages: {
  role: string; content: string; sources?: ChatResponse["sources"]; tool_evidence?: ChatResponse["tool_evidence"]; audio_evidence?: ChatResponse["audio_evidence"]; components?: ChatResponse["components"];
}[] };
export async function getSession(sessionId: string, signal?: AbortSignal): Promise<StoredSession | null> {
  return privateRequest(`/api/v1/sessions/${encodeURIComponent(sessionId)}`, { signal }, async (response, checkCurrent) => {
    if (response.status === 404) return null;
    return parseResponse<StoredSession>(response, checkCurrent);
  });
}
export async function listSessions(signal?: AbortSignal, offset = 0): Promise<SessionSummary[]> {
  const response = await privateRequest<{ sessions: SessionSummary[] }>(`/api/v1/sessions?limit=20&offset=${offset}`, { signal });
  return response.sessions;
}
export async function deleteSession(sessionId: string): Promise<void> {
  await privateRequest(`/api/v1/sessions/${encodeURIComponent(sessionId)}`, { method: "DELETE" }, async (response, checkCurrent) => {
    if (!response.ok) await parseResponse(response, checkCurrent);
  });
}
export async function analyzeAudio(file: File, signal?: AbortSignal, timing?: TurnLatencyTrace | null): Promise<AudioAnalysis> {
  if (file.size > 10 * 1024 * 1024) throw new Error("Choose an audio file of 10 MiB or less.");
  const body = new FormData(); body.append("file", file);
  return privateRequest("/api/v1/audio/analyze", { method: "POST", body, signal }, undefined, { trace: timing ?? null, kind: "audio" });
}
export async function getAudioAnalysis(analysisId: string, signal?: AbortSignal): Promise<AudioAnalysis> {
  return privateRequest(`/api/v1/audio/analyses/${encodeURIComponent(analysisId)}`, { signal });
}

export async function updateAnswer(sessionId: string, turnId: string, instruction: TurnInstruction, afterSequence: number, signal?: AbortSignal): Promise<InstructionResult> {
  return privateRequest(`/api/v1/chat/turns/${encodeURIComponent(turnId)}/instructions`, {
    method: "POST", signal, headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ session_id: sessionId, instruction_id: instruction.id, text: instruction.text, after_sequence: afterSequence }),
  });
}
export async function cancelAnswer(sessionId: string, turnId: string): Promise<{ status: "cancelled" | "completed"; response?: ChatResponse }> {
  return privateRequest(`/api/v1/chat/turns/${encodeURIComponent(turnId)}/cancel`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ session_id: sessionId }),
  });
}

/** Ephemeral local speech; uses this client's existing auth and CSRF lifecycle. */
export function voiceAvailability(signal?: AbortSignal): Promise<VoiceAvailability> {
  return privateRequest("/api/v1/voice/status", { method: "GET", signal });
}
export function transcribeVoice(audio: Blob, signal?: AbortSignal): Promise<VoiceTranscript> {
  const body = new FormData();
  body.append("file", audio, voiceFilename(audio));
  return privateRequest("/api/v1/voice/transcribe", { method: "POST", body, signal });
}


// Speech always resolves an owned saved answer server-side; no browser text is sent.
export async function speechAvailability(signal?: AbortSignal): Promise<SpeechStatus> {
  return privateRequest("/api/v1/speech/status", { signal, cache: "no-store" });
}
export async function speechMessages(sessionId: string, signal?: AbortSignal): Promise<{ messages: { index: number; message_id: number; content_sha256: string }[] }> {
  return privateRequest(`/api/v1/speech/messages?session_id=${encodeURIComponent(sessionId)}`, { signal, cache: "no-store" });
}
export async function createSpeech(reference: SpeechReference, voice: SpeechVoice, signal: AbortSignal, requestId: string): Promise<SpeechManifest> {
  return privateRequest("/api/v1/speech/jobs", { method: "POST", signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...reference, voice, request_id: requestId }) });
}
export async function getSpeechJob(id: string, signal: AbortSignal): Promise<SpeechManifest> {
  return privateRequest(`/api/v1/speech/jobs/${encodeURIComponent(id)}`, { signal, cache: "no-store" });
}
export async function getSpeechAudio(id: string, index: number, signal: AbortSignal): Promise<Blob> {
  return privateRequest(`/api/v1/speech/jobs/${encodeURIComponent(id)}/chunks/${index}`, { signal, cache: "no-store" }, async (response, checkCurrent) => {
    if (!response.ok) return parseResponse<Blob>(response, checkCurrent);
    const length = Number(response.headers.get("content-length"));
    if (length > 8 * 1024 * 1024) throw new Error("Speech segment exceeded its size limit.");
    const blob = await response.blob(); checkCurrent();
    if (!blob.size || blob.size > 8 * 1024 * 1024) throw new Error("Speech segment was empty or too large.");
    return blob;
  });
}
export async function cancelSpeechJob(id: string): Promise<unknown> {
  return privateRequest(`/api/v1/speech/jobs/${encodeURIComponent(id)}`, { method: "DELETE" });
}
export async function cancelSpeechRequest(id: string): Promise<unknown> {
  return privateRequest(`/api/v1/speech/requests/${encodeURIComponent(id)}`, { method: "DELETE" });
}
