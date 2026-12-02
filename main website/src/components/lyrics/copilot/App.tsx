"use client";
import { SpokenAnswerSettings, SpokenAnswerControls } from "./SpokenAnswers";
import { readConversationMode, useSpokenAnswers, writeConversationMode } from "./useSpokenAnswers";
import { ConversationModeSwitch, SpeechStage, type ConversationMode } from "./SpeechStage";
import { projectSpeechVisuals } from "./speechProjection";
import { isSavedSpeechAnswer, latestSavedSpeechTurn } from "./speechConversation";
import { speechMessages } from "./api";
import { ResponseFailure, canCompactRetry, compactRetry, restartBudgetedRequest, RECORDER_RELEASE_ENABLED, FILE_TRANSCRIPTION_RELEASE_ENABLED } from "./responseRecovery";


import {
  ArrowUp,
  AudioLines,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  FileAudio,
  LoaderCircle,
  Mic,
  Pause,
  Plus,
  Sparkles,
  Square,
  Upload,
  X,
} from "lucide-react";
import { FormEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { API_URL, AUTH_EXPIRED_EVENT, AUTH_UNAVAILABLE_EVENT, COPILOT_UNAVAILABLE_EVENT, CopilotAccessError, AuthenticationError, analyzeAudio, clearAuthentication, currentUser, getSession, listSessions, streamChat, updateAnswer, cancelAnswer, websiteSessionChanged } from "./api";
import type { AuthUser, SessionSummary } from "./api";
import { AnswerText } from "./AnswerText";
import { instructionText, PrivateDraftMemory, SteeringQueue } from "./steering";
import { attachLatencyTraceContainer, latencySubmissionTime, startTurnLatencyTrace, type LatencySubmission, type TurnLatencyTrace } from "./latencyTrace";
import { TheoryEvidence } from "./TheoryEvidence";
import { AudioAnalysisView, AudioEvidenceCards } from "./AudioEvidence";
import { audioSelectionError } from "./audioSelection";
import { snapshotStudioContext } from "./studioContext";
import { useVoiceInput } from "./useVoiceInput";
import { StudioPanel } from "./StudioPanel";
import type { StudioLive } from "./equalizer";
import { voiceAvailability, transcribeVoice } from "./api";
import { requestedConversationHint, setConversationHint, validConversationHint } from "./conversationHint";
import { installWorkspaceViewport } from "./workspaceViewport";
import type { AudioAnalysis, ChatResponse, CreativeRole, Message, StudioContext, TurnInstruction } from "./types";

function Sources({ sources }: { sources: NonNullable<Message["sources"]> }) {
  let webIndex = 0;
  let kbIndex = 0;
  return <details className="source-details"><summary>Sources ({sources.length})</summary><div className="sources">{sources.map((source, index) => {
    const isKnowledge = source.kind === "knowledge";
    const marker = source.marker || (isKnowledge ? `[KB${++kbIndex}]` : `[${++webIndex}]`);
    const title = (source.title || source.url || "Source")
      .replace(/^Local KB\s*—\s*/, "")
      .replace(/\b(?:verified_(?:history|lyrics|production|news_snapshot)|history|theory|genres|lyrics|production|current_news):\s*/g, "");
    const metadata = [source.publisher,
      source.published_at ? `Published ${source.published_at.slice(0, 10)}` :
        source.kind === "web" ? "Publication date unverified" : null,
      source.modified_at ? `Modified ${source.modified_at.slice(0, 10)}` : null,
      source.event_at ? `Event ${source.event_at.slice(0, 10)}` : null,
      (source.page_checked_at || source.retrieved_at) ? `Checked ${(source.page_checked_at || source.retrieved_at)!.slice(0, 10)}` : null,
      source.source_kind?.replaceAll("_", " "),
      source.provider ? `Search: ${source.provider}` : null,
    ].filter(Boolean).join(" · ");
    return <div key={index} className="source-item">{source.url && /^https?:\/\//i.test(source.url)
      ? <a href={source.url} target="_blank" rel="noreferrer">{marker} <AnswerText text={title} /></a>
      : <span title="Internal project knowledge base reference">{marker} <AnswerText text={title} /></span>}
      {metadata && <small>{metadata}</small>}
      {source.page_excerpt && <small className="source-excerpt"><AnswerText text={source.page_excerpt.slice(0, 600)} /></small>}
    </div>;
  })}</div></details>;
}

const ROLES: { id: CreativeRole; label: string; detail: string }[] = [
  { id: "dj", label: "DJ", detail: "Sets, transitions, energy" },
  { id: "singer", label: "Singer", detail: "Vocals, hooks, recording" },
  { id: "producer", label: "Producer", detail: "Arrangement, sound, mix" },
  { id: "musician", label: "Musician", detail: "Harmony, technique, melody" },
  { id: "general", label: "General", detail: "Music and platform help" },
];
const EQ_BANDS = [60, 120, 250, 500, 1000, 2000, 4000, 8000];
type View = "chat" | "studio" | "upload";
type Health = { status: string; provider?: string; model?: string };

const initialMessage: Message = { id: "welcome", author: "assistant", content: "Choose a role, ask a music question, or add a short audio clip and I will help you shape it." };

function WorkspaceTools({ view, setView, health, controls }: { view: View; setView: (view: View) => void; health: Health | null; controls: React.ReactNode }) {
  const views: { id: View; label: string }[] = [
    { id: "chat", label: "Conversation" },
    { id: "studio", label: "Audio studio" },
    { id: "upload", label: "Analyze audio" },
  ];
  return <div className="copilot-toolbar">
    {controls}
    <details className="workspace-tool-menu">
      <summary>{view === "chat" ? "Tools" : views.find(item => item.id === view)?.label}<ChevronDown size={14} aria-hidden="true" /></summary>
      <nav aria-label="DJ Copilot tools">
        {views.map(({ id, label }) => <button type="button" key={id} aria-pressed={view === id} onClick={event => {
          setView(id);
          const menu = event.currentTarget.closest("details");
          menu?.removeAttribute("open");
          menu?.querySelector("summary")?.focus();
        }}>{label}</button>)}
        {health && health.status !== "ok" && <p role="status">Copilot is temporarily unavailable.</p>}
      </nav>
    </details>
  </div>;
}

function RoleMenu({ role, setRole }: { role: CreativeRole; setRole: (role: CreativeRole) => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close); document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", key); };
  }, [open]);
  const current = ROLES.find(item => item.id === role);
  return <div className="role-menu" ref={box}>
    <button type="button" className="role-trigger" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen(v => !v)}>{current?.label}<ChevronDown size={13} aria-hidden="true" /></button>
    {open && <ul className="role-list" role="listbox" aria-label="Creative role">{ROLES.map(item => <li key={item.id}><button type="button" role="option" aria-selected={role === item.id} className={role === item.id ? "selected" : ""} onClick={() => { setRole(item.id); setOpen(false); }}><strong>{item.label}</strong><small>{item.detail}</small></button></li>)}</ul>}
  </div>;
}

type StudioLink = { opened: boolean; file: File | null; analysis: AudioAnalysis | null; live: { current: StudioLive } };
type AnswerDraft = { incomplete?: boolean; budgetExpired?: boolean; turnId: string; text: string; role: CreativeRole; file: File | null; instructions: TurnInstruction[]; audioAnalysisId: string | null; studio: StudioContext | null };
type ActiveAnswer = { draft: AnswerDraft; queue: SteeringQueue; controller: AbortController; userId: string; assistantId: string; trace: TurnLatencyTrace | null; accept: (response: ChatResponse) => void };
// Private draft recovery is deliberately memory-only and keyed by immutable,
// verified account ID plus conversation. Signing in as someone else never
// restores it. Three entries bound retained audio File references to 30 MiB.
const composerMemory = new PrivateDraftMemory<{ text: string; request: AnswerDraft | null }>(3);
function rememberComposer(owner: string, session: string, text: string, request: AnswerDraft | null, epoch: number) {
  composerMemory.put(owner, session, text || request ? { text, request } : null, epoch);
}
function latestComposerSession(ownerId: string): string | null { return composerMemory.latest(ownerId); }

function requestedPreviewSession(sessionHint?: string): string | null {
  // This is only a requested owner-checked read, never a credential.
  if (sessionHint !== undefined) return validConversationHint(sessionHint) ? sessionHint : null;
  return requestedConversationHint(window.location.href);
}

function ChatPanel({ ownerId, visible, mode, setMode, role, setRole, studio, selectedSession, restore, onAccepted, onMissing }: {
  ownerId: string; visible: boolean; mode: ConversationMode; setMode: (mode: ConversationMode) => void; role: CreativeRole; setRole: (role: CreativeRole) => void; studio: StudioLink;
  selectedSession: string; restore: boolean; onAccepted: () => void; onMissing: () => void;
}) {
  const speech = useSpokenAnswers(ownerId, visible, mode === "speech");
  const [showTranscript, setShowTranscript] = useState(false);
  const changeMode = (nextMode: ConversationMode) => {
    if (nextMode === mode) return;
    speech.stop();
    setShowTranscript(false);
    setMode(nextMode);
  };
  const draftEpoch = useRef(composerMemory.epoch);
  const restoredComposer = useRef(composerMemory.get(ownerId, selectedSession));
  const [messages, setMessages] = useState<Message[]>([initialMessage]);
  const [message, setMessage] = useState(restoredComposer.current?.text ?? "");
  const [busy, setBusy] = useState(false);
  const [replyStarted, setReplyStarted] = useState(false);
  const [progressStage, setProgressStage] = useState("preparing");
  const [error, setError] = useState("");
  const [suggestions, setSuggestions] = useState(["Plan a 60-minute DJ set", "Improve my chorus hook", "Make this mix wider"]);
  const sessionId = useRef(selectedSession);
  const [restoring, setRestoring] = useState(restore);
  const [restorationFailed, setRestorationFailed] = useState(false);
  const interactionStarted = useRef(false);
  const [attached, setAttached] = useState<File | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const voiceFileInput = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const paintTargets = useRef(new Map<string, { trace: TurnLatencyTrace; revision: number; accepted: boolean }>());
  useEffect(() => attachLatencyTraceContainer(scrollRef.current), []);
  useLayoutEffect(() => {
    for (const [id, target] of paintTargets.current) {
      if (target.trace.finished) { paintTargets.current.delete(id); continue; }
      const element = scrollRef.current?.querySelector<HTMLElement>(`[data-latency-answer-id="${id}"] .message-content`);
      if (element) target.trace.observe(element, target.revision, target.accepted);
    }
  }, [messages]);
  useEffect(() => {
    if (!restore) return;
    let active = true;
    const restoration = new AbortController();
    void getSession(sessionId.current, restoration.signal).then(stored => {
      if (!active) return;
      if (!stored) { onMissing(); return; }
      if (interactionStarted.current || stored.messages.length === 0) return;
      setMessages([initialMessage, ...stored.messages.map((item, index) => ({
        id: `restored-${index}`,
        author: item.role === "user" ? "user" as const : "assistant" as const,
        content: item.content,
        sources: item.sources ?? [],
        tool_evidence: item.tool_evidence ?? [],
        audio_evidence: item.audio_evidence ?? [], components: item.components ?? [],
      }))]);
      // Older history shape remains unchanged; speech metadata is owner checked separately.
      void speechMessages(sessionId.current, restoration.signal).then(metadata => {
        if (!active || restoration.signal.aborted) return;
        const ids = new Map(metadata.messages.map(item => [item.index, item.message_id]));
        setMessages(items => items.map(item => {
          const match = /^restored-(\d+)$/.exec(item.id);
          const id = match ? ids.get(Number(match[1])) : undefined;
          return item.author === "assistant" && id !== undefined
            ? { ...item, speech_reference: { session_id: sessionId.current, message_id: id } } : item;
        }));
      }).catch(() => { /* Speech may be unavailable without affecting history. */ });
      const savedRole = stored.profile?.role;
      if (["dj", "singer", "producer", "musician", "general"].includes(savedRole)) {
        setRole(savedRole as CreativeRole);
      }
    }).catch(err => {
      if (active && !restoration.signal.aborted && !(err instanceof AuthenticationError)) {
        setRestorationFailed(true);
        setError("This conversation could not be restored. Reopen it from Conversations to retry.");
      }
    }).finally(() => { if (active) setRestoring(false); });
    return () => { active = false; restoration.abort(); };
  }, [restore, setRole, onMissing]);
  const currentDraft = useRef(message);
  currentDraft.current = message;
  const voice = useVoiceInput({ enabled: visible && (RECORDER_RELEASE_ENABLED || FILE_TRANSCRIPTION_RELEASE_ENABLED), availability: voiceAvailability, transcribe: transcribeVoice,
    getDraft: () => currentDraft.current,
    setDraft: value => { currentDraft.current = value; setMessage(value); } });
  const activeTurn = useRef<ActiveAnswer | null>(null);
  const mounted = useRef(true);
  const [notice, setNotice] = useState("");
  const [recoverable, setRecoverable] = useState<AnswerDraft | null>(restoredComposer.current?.request ?? null);
  const recoveryRef = useRef(recoverable); recoveryRef.current = recoverable;
  const lifecycle = useRef(0);
  const [, redrawUpdates] = useState(0);
  useEffect(() => {
    mounted.current = true;
    const leave = () => {
      const active = activeTurn.current;
      active?.trace?.end("cancelled"); active?.queue.stop(); active?.controller.abort();
    };
    window.addEventListener("pagehide", leave);
    return () => {
      mounted.current = false;
      for (const target of paintTargets.current.values()) target.trace.end("cancelled");
      paintTargets.current.clear();
      window.removeEventListener("pagehide", leave);
      const active = activeTurn.current;
      rememberComposer(ownerId, selectedSession, currentDraft.current, active ? { ...active.draft, instructions: active.queue.submitted.map(item => ({ ...item })) } : recoveryRef.current, draftEpoch.current);
      lifecycle.current += 1;
      activeTurn.current = null;
      active?.queue.stop();
      if (active?.queue.ready) void cancelAnswer(selectedSession, active.draft.turnId).catch(() => {});
      active?.controller.abort();
    };
  }, [ownerId, selectedSession]);
  useEffect(() => {
    if (mode === "text") scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [messages, busy, notice, mode]);

  async function runTurn(draft: AnswerDraft, submission: LatencySubmission = latencySubmissionTime()): Promise<void> {
    if (activeTurn.current || !mounted.current) return;
    speech.stop();
    // A retry starts a fresh active attempt; a later user Stop is not truncation.
    draft = { ...draft, incomplete: false, budgetExpired: false };
    const trace = startTurnLatencyTrace(draft.turnId, "website-embedded", submission.at);
    trace?.inputTiming(submission);
    trace?.revision(draft.instructions.length);
    interactionStarted.current = true;
    lifecycle.current += 1;
    const current = new AbortController();
    const userId = crypto.randomUUID();
    const assistantId = crypto.randomUUID();
    if (trace) paintTargets.current.set(assistantId, { trace, revision: draft.instructions.length, accepted: false });
    let streamed = "";
    let following: TurnInstruction[] = [];
    const isCurrent = () => mounted.current && activeTurn.current === active;
    const removeDraft = () => {
      trace?.revision(queue.revision);
      const target = paintTargets.current.get(assistantId);
      if (target) { target.revision = queue.revision; target.accepted = false; }
      streamed = "";
      setReplyStarted(false);
      setMessages(list => list.filter(item => item.id !== assistantId));
    };
    const accept = (response: ChatResponse) => {
      if (!mounted.current) return;
      const revision = response.instructions?.length ?? queue.revision;
      trace?.accept(revision, { requestId: response.quality?.request_id, buffered: response.quality?.buffered,
        quality: response.quality?.status, retries: response.quality?.retry_count, performance: response.performance },
        Boolean(streamed.trim()) && response.reply.startsWith(streamed));
      const target = paintTargets.current.get(assistantId);
      if (target) { target.revision = revision; target.accepted = true; }
      const accepted: Message = { id: assistantId, author: "assistant", content: response.reply,
        speech_reference: { session_id: sessionId.current, client_turn_id: draft.turnId },
        sources: response.sources ?? [], tool_evidence: response.tool_evidence ?? [],
        audio_evidence: response.audio_evidence ?? [], components: response.components ?? [] };
      const content = instructionText(response.original_request ?? draft.text, response.instructions ?? draft.instructions);
      setMessages(list => {
        const updated = list.map(item => item.id === userId ? { ...item, content } : item.id === assistantId ? accepted : item);
        if (!updated.some(item => item.id === userId)) updated.push({ id: userId, author: "user", content });
        if (!updated.some(item => item.id === assistantId)) updated.push(accepted);
        return updated;
      });
      setSuggestions(response.suggested_actions?.slice(0, 3) || []);
      onAccepted();
      if (activeTurn.current === active && !current.signal.aborted) speech.accepted({ session_id: sessionId.current, client_turn_id: draft.turnId }, assistantId);
    };
    const queue = new SteeringQueue(draft.text, draft.instructions, {
      send: (instruction, afterSequence, signal) => updateAnswer(sessionId.current, draft.turnId, instruction, afterSequence, signal),
      change: () => {
        if (!isCurrent()) return;
        redrawUpdates(value => value + 1);
        setMessages(list => list.map(item => item.id === userId ? { ...item, content: instructionText(draft.text, queue.submitted) } : item));
      },
      acknowledged: () => {
        if (!isCurrent()) return;
        removeDraft();
        setError(""); setNotice("Updating your answer with your new instructions."); setProgressStage("updating");
      },
      failure: reason => {
        if (!isCurrent()) return;
        setNotice("Your update is retained below. Retry it, or wait for the current answer and send it as a follow-up.");
        setError(reason instanceof Error ? reason.message : "The update could not be delivered.");
      },
      completed: response => {
        if (!isCurrent()) return;
        accept(response);
        setNotice("The previous answer was already saved; applying your new instruction as a follow-up.");
      },
    });
    const active: ActiveAnswer = { draft, queue, controller: current, userId, assistantId, trace, accept };
    activeTurn.current = active;
    setError(""); setNotice(""); setRecoverable(null); setBusy(true); setReplyStarted(false); setProgressStage("preparing");
    setMessages(list => [...list, { id: userId, author: "user", content: instructionText(draft.text, draft.instructions) }]);
    try {
      if (draft.file && !draft.audioAnalysisId) {
        setProgressStage("analyzing_audio");
        trace?.stage("analyzing_audio"); trace?.mark("audio_start");
        const result = await analyzeAudio(draft.file, current.signal, trace);
        trace?.mark("audio_complete");
        if (!result.analysis_id || !result.measurements) throw new Error("The server returned an older analysis. Retry after the API is updated.");
        draft.audioAnalysisId = result.analysis_id;
      }
      if (!isCurrent() || current.signal.aborted) return;
      const response = await streamChat(sessionId.current, draft.role, draft.text, (delta, revision) => {
        if (!isCurrent() || queue.pending.length || queue.completedResponse || (revision !== undefined && revision < queue.revision)) return;
        const target = paintTargets.current.get(assistantId);
        if (target) { target.revision = revision ?? queue.revision; target.accepted = false; }
        setReplyStarted(true); streamed += delta;
        const content = streamed;
        setMessages(list => list.some(item => item.id === assistantId)
          ? list.map(item => item.id === assistantId ? { ...item, content } : item)
          : [...list, { id: assistantId, author: "assistant", content }]);
      }, current.signal, draft.studio, stage => {
        if (isCurrent()) setProgressStage(stage);
      }, draft.turnId, draft.audioAnalysisId, {
        instructions: draft.instructions,
        onTurn: event => { if (isCurrent()) queue.receive(event); },
        onReset: event => {
          if (!isCurrent() || !queue.receive(event)) return;
          removeDraft(); setNotice(event.message || "Updating your answer with your new instructions."); setProgressStage("updating");
        },
      }, trace);
      if (!isCurrent() || current.signal.aborted) return;
      following = queue.finish(response);
      accept(response);
      if (following.length) setNotice("The previous answer was already saved; applying your new instruction as a follow-up.");
      else setNotice(response.instructions?.length ? "Answer updated with your instructions." : "");
    } catch (reason) {
      if (!isCurrent()) { trace?.end(current.signal.aborted ? "cancelled" : "failed"); return; }
      if (queue.completedResponse && !current.signal.aborted) {
        following = queue.finish(queue.completedResponse);
        accept(queue.completedResponse);
      } else {
        trace?.end(current.signal.aborted ? "cancelled" : "failed");
        queue.stop();
        setMessages(list => list.filter(item => item.id !== assistantId && item.id !== userId));
        setRecoverable({ ...draft, instructions: queue.submitted.map(item => ({ ...item })), incomplete: reason instanceof ResponseFailure && reason.incomplete, budgetExpired: reason instanceof ResponseFailure && reason.budgetExpired });
        if (!current.signal.aborted && !(reason instanceof AuthenticationError)) {
          setError(reason instanceof Error ? reason.message : "Could not reach the copilot.");
        }
      }
    } finally {
      queue.stop();
      if (isCurrent()) { activeTurn.current = null; setBusy(false); redrawUpdates(value => value + 1); }
    }
    if (following.length && mounted.current && !current.signal.aborted && !activeTurn.current) {
      const [first, ...rest] = following;
      const followedAt = trace?.instructionTime(queue.submitted.findIndex(item => item.id === first.id) + 1);
      const submission = latencySubmissionTime(followedAt, "steering-instruction");
      await runTurn({ ...draft, turnId: crypto.randomUUID(), text: first.text, instructions: rest, file: null }, submission);
    }
  }

  const submit = async (event?: FormEvent, preset?: string, input?: LatencySubmission) => {
    const submission = input ?? latencySubmissionTime(event?.timeStamp, event ? "form-submit" : "handler-entry");
    const submittedAt = submission.at;
    event?.preventDefault();
    if (restoring || restorationFailed) return;
    let text = (preset ?? currentDraft.current).trim();
    const active = activeTurn.current;
    if (active) {
      if (!text) return;
      try {
        active.queue.add(text);
        active.trace?.instruction(active.queue.submitted.length, submittedAt);
        currentDraft.current = ""; setMessage(""); if (voice.active) voice.cancel();
        setNotice(active.queue.completedResponse ? "The previous answer was already saved; applying your new instruction as a follow-up." : "Sending your new instructions…");
        if (!active.queue.failed) setError("");
      } catch (reason) { setError(reason instanceof Error ? reason.message : "The instruction could not be sent."); }
      return;
    }
    if (!text && !attached) return;
    if (!text) text = "Please review this audio.";
    const file = preset ? null : attached;
    currentDraft.current = ""; setMessage(""); setAttached(null); setNotice(""); if (voice.active) voice.cancel();
    await runTurn({ turnId: crypto.randomUUID(), text, role, file, instructions: [], audioAnalysisId: file ? null : studio.analysis?.analysis_id ?? null,
      studio: snapshotStudioContext({ opened: studio.opened, file: studio.file, live: studio.live.current }, EQ_BANDS) }, submission);
  };
  const pick = (f?: File) => { if (!f) return; const problem = audioSelectionError(f); if (problem) { setError(problem); return; } setError(""); setAttached(f); };
  const stop = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    speech.stop();
    const active = activeTurn.current;
    if (!active) return;
    const stopEpoch = ++lifecycle.current;
    active.trace?.end("cancelled");
    active.queue.stop();
    activeTurn.current = null;
    active.controller.abort();
    setBusy(false); setReplyStarted(false);
    setNotice("Stopping this answer. Your request is retained below.");
    setRecoverable({ ...active.draft, instructions: active.queue.submitted.map(item => ({ ...item })) });
    if (!active.queue.completedResponse) setMessages(list => list.filter(item => item.id !== active.assistantId && item.id !== active.userId));
    if (active.queue.ready) void cancelAnswer(sessionId.current, active.draft.turnId).then(result => {
      if (!mounted.current || lifecycle.current !== stopEpoch || activeTurn.current) return;
      if (result.status === "completed" && result.response) {
        active.accept(result.response);
        setNotice("The answer had already saved. Pending updates have been stopped; any unsaved request remains recoverable below.");
      } else setNotice("Stopped. Your request is retained below, and your unsent text is unchanged.");
    }).catch(() => {
      if (mounted.current && lifecycle.current === stopEpoch && !activeTurn.current) setNotice("The connection was stopped. Reopen Conversations to check whether an answer had already saved; your request is retained below.");
    });
    else setNotice("Stopped. Your request is retained below, and your unsent text is unchanged.");
  };
  const started = messages.some(item => item.author === "user");
  const textMode = mode === "text";
  const turn = useMemo(() => latestSavedSpeechTurn(messages), [messages]);
  const answer = turn?.answer;
  const pauseSpeech = !textMode && !busy && speech.state.phase === "playing" && speech.state.messageKey === answer?.id;
  const primaryLabel = pauseSpeech ? "Pause speech" : busy ? "Update this answer" : "Send message";
  const stopAvailable = busy || speech.active;
  const stopLabel = busy ? "Stop generating" : "Stop all speech";
  const request = turn?.request ?? "";
  const previousRequest = turn?.previousRequest;
  const visual = useMemo(() => !textMode && answer
    ? projectSpeechVisuals(answer, request, previousRequest)
    : null, [textMode, answer, request, previousRequest]);
  const progress: Record<string, string> = {
    analyzing_audio: "Uploading and measuring audio…", preparing: "Preparing…",
    retrieving: "Finding and checking sources…", generating: replyStarted ? "Writing…" : "Thinking…",
    validating: "Checking your requirements…", correcting: "Refining the answer…",
    continuing: "Continuing the answer…", saving: "Saving…",
    updating: "Updating your answer with your new instructions…",
    draining: "Finishing the previous draft before updating your answer…",
  };

  return <section className={`chat-layout ${started ? "started" : "landing"} mode-${mode}`}>
    <section className="chat-shell panel" aria-label={textMode ? "Text conversation" : "Speech conversation"}>
      {restoring && <p className="account-notice" role="status">Restoring conversation…</p>}
      {textMode && !started && !restoring && !restorationFailed && <div className="copilot-welcome"><h2>What are you making?</h2></div>}
      {!textMode && <SpeechStage
        speech={speech} busy={busy} visible={visible}
        answer={answer && { id: answer.id, reference: answer.speech_reference }}
        showTranscript={showTranscript}
        onToggleTranscript={() => setShowTranscript(open => !open)}
        onTextMode={() => changeMode("text")}
      >
        {visual && (visual.blocks.length > 0 || visual.showToolEvidence || visual.showAudioEvidence) ? <>
          {visual.blocks.map((block, index) => <div className="speech-result message-content" key={index}>
            {block.kind === "recommendations" && <h2 className="speech-result-label">Song picks</h2>}
            <AnswerText text={block.markdown} notation allowTables />
          </div>)}
          {visual.showToolEvidence && answer?.tool_evidence?.length ? <TheoryEvidence results={answer.tool_evidence} /> : null}
          {visual.showAudioEvidence && answer?.audio_evidence?.length ? <AudioEvidenceCards evidence={answer.audio_evidence} /> : null}
        </> : null}
      </SpeechStage>}
      <div className="messages" ref={scrollRef} hidden={!textMode && !showTranscript}
        aria-label={!textMode ? "Conversation transcript" : undefined} aria-live={textMode ? "polite" : undefined}>
        {(textMode || showTranscript) && messages.filter(item => item.id !== "welcome" &&
          (textMode || item.author === "user" || isSavedSpeechAnswer(item))).map(item => <article
          className={`message ${item.author}`} key={item.id}
          data-latency-answer-id={paintTargets.current.has(item.id) ? item.id : undefined}>
          <div className="message-content"><AnswerText text={item.content} notation={item.author === "assistant"}
            allowTables={item.author === "assistant"} /></div>
          {item.tool_evidence?.length ? <TheoryEvidence results={item.tool_evidence} /> : null}
          {item.audio_evidence?.length ? <AudioEvidenceCards evidence={item.audio_evidence} /> : null}
          {textMode && item.sources?.length ? <Sources sources={item.sources} /> : null}
          {textMode && item.author === "assistant" && item.speech_reference && <SpokenAnswerControls
            speech={speech} reference={item.speech_reference} messageKey={item.id} />}
        </article>)}
      </div>
      {textMode && busy && <div className="thinking" role="status"><span /><span /><span /> {progress[progressStage] || "Working…"}</div>}
      {error && <div className="error" role="alert"><CircleAlert size={17} />{error}<button onClick={() => setError("")} aria-label="Dismiss error"><X size={16} /></button></div>}
      {textMode && !started && !busy && !restoring && !restorationFailed && <div className="suggestions">
        {suggestions.map(item => <button key={item} onClick={event => submit(undefined, item,
          latencySubmissionTime(event.timeStamp, "suggestion-click"))}>{item}</button>)}
      </div>}
      {notice && <p className="steering-notice" role="status">{notice}</p>}{activeTurn.current?.queue.failed && <div className="steering-recovery"><p>Undelivered instructions are kept in order:</p><ol>{activeTurn.current.queue.pending.map(item => <li key={item.id}>{item.text}</li>)}</ol><button type="button" onClick={() => { activeTurn.current?.queue.retry(); setError(""); }}>Retry update</button></div>}{recoverable && <details className="steering-recovery" open={recoverable.incomplete || recoverable.budgetExpired || undefined}><summary>{recoverable.budgetExpired ? "Recover timed-out request" : recoverable.incomplete ? "Recover incomplete answer" : "Recover stopped or interrupted request"}</summary>{recoverable.budgetExpired && <p>This request’s time budget has ended. Check for an already saved answer, or explicitly start a new request using your normal allowance.</p>}{recoverable.incomplete && <p>The model stopped before completing the answer. No turn was saved. Your original request and updates are retained; a compact retry uses your normal allowance.</p>}<pre>{instructionText(recoverable.text, recoverable.instructions)}</pre><div>{recoverable.incomplete && <button type="button" disabled={busy || restoring || restorationFailed || !canCompactRetry(recoverable)} onClick={event => { const submission = latencySubmissionTime(event.timeStamp, "retry-click"); const next = compactRetry(recoverable); if (next) void runTurn(next, submission); }}>Retry as a compact answer</button>}<button type="button" disabled={busy || restoring || restorationFailed} onClick={event => { const submission = latencySubmissionTime(event.timeStamp, "retry-click"); void runTurn(recoverable, submission); }}>{recoverable.budgetExpired ? "Check for saved answer" : "Retry this request"}</button>{recoverable.budgetExpired && <button type="button" disabled={busy || restoring || restorationFailed} onClick={event => { const submission = latencySubmissionTime(event.timeStamp, "retry-click"); const next = restartBudgetedRequest(recoverable); if (next) void runTurn(next, submission); }}>Start a new budgeted request</button>}<button type="button" onClick={() => { const text = instructionText(recoverable.text, recoverable.instructions); const next = currentDraft.current ? `${currentDraft.current}\n\n${text}` : text; currentDraft.current = next; setMessage(next); setRecoverable(null); }}>Add to composer</button><button type="button" aria-label="Discard recovered request" onClick={() => setRecoverable(null)}>Discard</button></div></details>}
      <form className="composer composer-col" onSubmit={submit}>
        <div className="composer-mode-row">
          <ConversationModeSwitch mode={mode} onChange={changeMode} />
          {mode === "text" && <details className="text-playback-settings">
            <summary>Playback settings</summary>
            <SpokenAnswerSettings speech={speech} />
          </details>}
        </div>
        {attached && <div className="attach-chip">
          <FileAudio size={15} /><span>{attached.name}</span>
          <button type="button" aria-label="Remove attachment" onClick={() => setAttached(null)}><X size={14} /></button>
        </div>}
        <textarea aria-label="Message roroDJ" disabled={restoring || restorationFailed} value={message}
          onChange={event => { currentDraft.current = event.target.value; setMessage(event.target.value); }}
          onKeyDown={event => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void submit(undefined, undefined, latencySubmissionTime(event.timeStamp, "enter-key"));
            }
          }}
          placeholder={voice.listening ? "Listening…" : busy ? "Add instructions to this answer…" : "Ask RORO about music…"} rows={2}
        />
        <div className="composer-bar">
          <div className="composer-left">
            {FILE_TRANSCRIPTION_RELEASE_ENABLED && <>
              <input ref={voiceFileInput} type="file" accept=".wav,.webm,.m4a,.ogg,.mp3" aria-label="Choose a voice recording"
                hidden onChange={event => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) void voice.transcribeRecording(file);
                }} />
              <button type="button" className="tool-button" aria-label="Transcribe voice recording"
                disabled={voice.active || restoring || restorationFailed} onClick={() => voiceFileInput.current?.click()}>
                <FileAudio size={18} aria-hidden="true" />
              </button>
            </>}
            <input ref={fileInput} type="file" accept=".wav,.flac,.ogg,.mp3,.m4a,.aac,audio/*" hidden
              onChange={event => { pick(event.target.files?.[0]); event.target.value = ""; }} />
            <button type="button" className="tool-button attachment-button" aria-label="Attach audio" title="Attach audio" disabled={busy || restoring || restorationFailed}
              onClick={() => fileInput.current?.click()}><Plus size={20} aria-hidden="true" /></button>
          </div>
          <div className="composer-right">
            <RoleMenu role={role} setRole={setRole} />
            {RECORDER_RELEASE_ENABLED && <button type="button" className={`tool-button ${voice.listening ? "listening" : ""}`}
              aria-label={voice.label} aria-pressed={voice.active} title="Voice input" disabled={restoring || restorationFailed}
              onClick={() => void voice.toggle()}><Mic size={18} aria-hidden="true" /></button>}
            {stopAvailable ? <button type="button" className="send-button is-stop" onClick={stop}
              aria-label={stopLabel} title={stopLabel}>
              <Square size={15} fill="currentColor" aria-hidden="true" />
            </button> : !textMode && <span className="send-button stop-placeholder" aria-hidden="true" />}
            <button type={pauseSpeech ? "button" : "submit"} className="send-button" onClick={event => {
              event.preventDefault();
              // A second click in the same gesture must not submit a draft after Pause changes to Send.
              if (event.detail > 1) return;
              if (pauseSpeech) { speech.pause(); return; }
              void submit(undefined, undefined, latencySubmissionTime(event.timeStamp, "send-click"));
            }} disabled={!pauseSpeech && (restoring || restorationFailed || (!message.trim() && (busy || !attached)))}
              aria-label={primaryLabel} title={primaryLabel}>
              {pauseSpeech ? <Pause size={20} aria-hidden="true" /> : <ArrowUp size={20} aria-hidden="true" />}
            </button>
          </div>
        </div>
      </form>
    </section>
  </section>;
}

function AnalysisReport({ analysis }: { analysis: AudioAnalysis | null }) {
  if (!analysis) return <div className="empty-state"><AudioLines size={32} /><strong>Signal report is waiting.</strong><p>Upload a supported short clip for measured channel levels, spectral bands and timestamped evidence.</p></div>;
  return <AudioAnalysisView analysis={analysis} />;
}

function UploadPanel({ analysis, setAnalysis, setStudioFile }: { analysis: AudioAnalysis | null; setAnalysis: (a: AudioAnalysis | null) => void; setStudioFile: (f: File | null) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => { request.current?.abort(); }, []);
  const stop = () => { request.current?.abort(); request.current = null; setLoading(false); setError("Analysis stopped. No partial measurements were attached."); };
  const select = (picked?: File) => {
    if (!picked) return;
    request.current?.abort(); request.current = null; setLoading(false); setAnalysis(null); setStudioFile(null);
    const problem = audioSelectionError(picked);
    if (problem) { setFile(null); setError(problem); return; }
    setFile(picked); setStudioFile(picked); setError("");
  };
  const analyze = async () => {
    if (!file || loading) return;
    const current = new AbortController(); request.current = current; setAnalysis(null); setLoading(true); setError("");
    try {
      const result = await analyzeAudio(file, current.signal);
      if (request.current !== current) return;
      if (!result.analysis_id || !result.measurements) throw new Error("The server has not provided current owned audio evidence. Retry after the API is updated.");
      setAnalysis(result);
    } catch (e) {
      if (request.current === current && !current.signal.aborted && !(e instanceof AuthenticationError)) setError(e instanceof Error ? e.message : "Analysis failed");
    } finally { if (request.current === current) { request.current = null; setLoading(false); } }
  };
  return <section className="content-grid upload-layout"><section className="panel upload-panel"><span className="eyebrow">Media intake</span><h2>Measure a short audio idea.</h2>
    <label className="dropzone" onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); select(e.dataTransfer.files?.[0]); }}><Upload size={30} /><strong>Drag a file here or browse</strong><span>WAV, FLAC, OGG, MP3, audio-only M4A/AAC · 10 MiB · 60 seconds maximum</span><input type="file" accept=".wav,.flac,.ogg,.mp3,.m4a,.aac,audio/*" aria-label="Choose audio for analysis" onChange={e => { select(e.target.files?.[0]); e.target.value = ""; }} /></label>
    {file && <div className="file-row"><FileAudio /><span><strong>{file.name}</strong><small>{(file.size / 1024 / 1024).toFixed(1)} MiB</small></span><button onClick={() => { stop(); setFile(null); setAnalysis(null); setStudioFile(null); setError(""); }} aria-label="Remove file"><X size={17} /></button></div>}
    {error && <p className="error-text" role="alert">{error}</p>}
    <button className="primary-button" disabled={!file && !loading} onClick={loading ? stop : analyze}>{loading ? <Square size={18} /> : <Sparkles size={18} />}{loading ? "Stop analysis" : "Analyze audio"}</button>
    {loading && <p role="status">Uploading and measuring audio… Stop is available.</p>}
    {analysis?.analysis_id && <p role="status">Measurements are ready. Ask Copilot about this clip; the server will verify its reference. New conversation clears the attachment.</p>}
    <p className="upload-retention-note">Raw uploads are removed after processing. Accepted replies retain their measured evidence; unaccepted references expire after 30 days. No transcription or instrument identification is provided.</p>
  </section><aside className="panel report-panel"><span className="eyebrow">Measured evidence</span><AnalysisReport analysis={analysis} /></aside></section>;
}

function SignIn({ notice, accessNotice = false, onReconnect }: { notice: string; accessNotice?: boolean; onReconnect: () => void }) {
  return <section className="sign-in-layout"><section className="panel sign-in-panel">
    <span className="eyebrow">DJ Copilot</span><h2>Open your DJ workspace.</h2>
    <p>{accessNotice ? "Your RORO account is signed in. Copilot access is managed separately; your other tools remain available."
      : "Sign in to open your private conversations and audio tools in Lyric Lab."}</p>
    {notice && <p className="account-notice" role="status">{notice}</p>}
    {accessNotice ? <button type="button" className="ghost-button" onClick={onReconnect}>Check Copilot access</button> : <>
      <a className="primary-button" href="/signin?next=%2Flyrics"><ChevronRight size={18} aria-hidden="true" />Sign in</a>
      <p><a href="/signup">Create an account</a></p>
      <button type="button" className="ghost-button" onClick={onReconnect}>Check website session</button>
    </>}
  </section></section>;
}

function PrivateWorkspace({ user, health, sessionHint, visible }: {
  user: AuthUser; health: Health | null; sessionHint?: string; visible: boolean;
}) {
  const [view, setView] = useState<View>("chat");
  const [mode, setMode] = useState<ConversationMode>(() => readConversationMode(user.id));
  const selectMode = useCallback((nextMode: ConversationMode) => {
    setMode(nextMode);
    writeConversationMode(user.id, nextMode);
  }, [user.id]);
  // Studio controls belong to this owner-keyed workspace. Retain their context
  // after returning to chat/new conversations, as the visible EQ also persists.
  const [studioOpened, setStudioOpened] = useState(false);
  const selectView = useCallback((nextView: View) => {
    if (nextView === "studio") setStudioOpened(true);
    setView(nextView);
  }, []);
  const [role, setRole] = useState<CreativeRole>("dj");
  const [analysis, setAnalysis] = useState<AudioAnalysis | null>(null);
  const [studioFile, setStudioFile] = useState<File | null>(null);
  const studioLive = useRef<StudioLive>({ gains: EQ_BANDS.map(() => 0), playing: false, time: 0 });
  const updateStudioLive = useCallback((state: StudioLive) => { studioLive.current = state; }, []);
  const [sessionId, setSessionId] = useState<string>(() => crypto.randomUUID());
  const [conversationRevision, setConversationRevision] = useState(0);
  const [restore, setRestore] = useState(false);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [listBusy, setListBusy] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [notice, setNotice] = useState("");
  const [requestedSession] = useState(() => requestedPreviewSession(sessionHint) || latestComposerSession(user.id));
  const [initializing, setInitializing] = useState(() => Boolean(requestedSession));
  const listing = useRef<AbortController | null>(null);
  const refreshSessions = useCallback(async (offset = 0) => {
    listing.current?.abort(); const request = new AbortController(); listing.current = request; setListBusy(true);
    try {
      const page = await listSessions(request.signal, offset);
      if (request.signal.aborted) return;
      setSessions(existing => offset === 0 ? page : [...new Map([...existing, ...page].map(item => [item.id, item])).values()]);
      setHasMore(page.length === 20);
    } catch (err) {
      if (!request.signal.aborted && !(err instanceof AuthenticationError)) setNotice("Conversations could not be loaded. Use Refresh to retry.");
    } finally { if (listing.current === request) { listing.current = null; setListBusy(false); } }
  }, []);
  const newConversation = useCallback(() => { setAnalysis(null); setStudioFile(null); setConversationHint(null); setSessionId(crypto.randomUUID()); setConversationRevision(value => value + 1); setRestore(false); setRole("dj"); setView("chat"); }, []);
  const missingConversation = useCallback(() => { setNotice("That conversation is unavailable for this account."); newConversation(); }, [newConversation]);
  const accepted = useCallback(() => { setConversationHint(sessionId); void refreshSessions(); }, [refreshSessions, sessionId]);
  useEffect(() => {
    const request = new AbortController();
    const listingStart = window.setTimeout(() => { void refreshSessions(); }, 0);
    const preview = requestedSession;
    if (!preview) { setConversationHint(null); return () => { clearTimeout(listingStart); request.abort(); listing.current?.abort(); }; }
    void getSession(preview, request.signal).then(stored => {
      if (request.signal.aborted) return;
      if (stored) { setSessionId(preview); setRestore(true); }
      else if (composerMemory.has(user.id, preview)) {
        setSessionId(preview); setRestore(false);
        setNotice("Your unsent request from this browser was restored. Nothing resumes until you send or retry it.");
      } else { setConversationHint(null); setNotice("That requested conversation is unavailable for this account. Start a new conversation or choose one below."); }
    }).catch(err => {
      if (!request.signal.aborted && !(err instanceof AuthenticationError)) setNotice("The requested conversation could not be restored.");
    }).finally(() => { if (!request.signal.aborted) setInitializing(false); });
    return () => { clearTimeout(listingStart); request.abort(); listing.current?.abort(); };
  }, [refreshSessions, requestedSession, user.id]);
  const conversationControls = <section className="conversation-toolbar" aria-label="Your conversations">
      <details className="conversation-menu"><summary>Conversations {listBusy && <LoaderCircle className="spin" size={14} />}<ChevronDown size={14} /></summary><div className="conversation-menu-content">
        <div className="conversation-menu-heading"><strong>Your conversations</strong><button className="ghost-button" disabled={listBusy} onClick={() => void refreshSessions()}>Refresh</button></div>
        {sessions.length === 0 && <p>{listBusy ? "Loading…" : "No saved conversations yet."}</p>}
        {sessions.map(session => <button className={`conversation-item ${restore && session.id === sessionId ? "selected" : ""}`} key={session.id} onClick={event => { setAnalysis(null); setStudioFile(null); setConversationHint(session.id); setSessionId(session.id); setConversationRevision(value => value + 1); setRestore(true); setNotice(""); setView("chat"); event.currentTarget.closest("details")?.removeAttribute("open"); }}><strong>{ROLES.find(item => item.id === session.role)?.label || "Music"} conversation</strong><small>{new Date(session.updated_at).toLocaleString()} · {session.message_count} messages</small></button>)}
        {hasMore && <button className="ghost-button" disabled={listBusy} onClick={() => void refreshSessions(sessions.length)}>Load more</button>}
      </div></details><button className="ghost-button" onClick={() => { setNotice(""); newConversation(); }} disabled={initializing}><Plus size={15} />New conversation</button>
    </section>;
  return <><WorkspaceTools view={view} setView={selectView} health={health} controls={conversationControls} /><div className="copilot-workspace">
    {notice && <p className="account-notice" role="status">{notice}</p>}
    {initializing ? <p className="account-notice" role="status">Checking your conversation…</p> : <div hidden={view !== "chat"}><ChatPanel visible={visible && view === "chat"} mode={mode} setMode={selectMode} ownerId={user.id} key={`${user.id}:${sessionId}:${conversationRevision}`} role={role} setRole={setRole} selectedSession={sessionId} restore={restore} onAccepted={accepted} onMissing={missingConversation} studio={{ opened: studioOpened, file: studioFile, analysis, live: studioLive }} /></div>}
    <div hidden={view !== "studio"}><StudioPanel visible={visible && view === "studio"} file={studioFile} setFile={file => { setAnalysis(null); setStudioFile(file); }} onLive={updateStudioLive} /></div>
    {view === "upload" && <UploadPanel analysis={analysis} setAnalysis={setAnalysis} setStudioFile={setStudioFile} />}
  </div></>;
}

export default function App({ sessionHint, visible = true }: { sessionHint?: string; visible?: boolean }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [checking, setChecking] = useState(true);
  const [notice, setNotice] = useState("");
  const [accessNotice, setAccessNotice] = useState(false);
  const authRequest = useRef<AbortController | null>(null);
  const lastAuthCheck = useRef(0);
  const workspace = useRef<HTMLDivElement>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const invalidateWorkspace = useCallback((message: string) => {
    composerMemory.clear();
    setConversationHint(null); clearAuthentication(); setUser(null); setNotice(message); setAccessNotice(false);
  }, []);
  const refreshAuthentication = useCallback(async (force = false) => {
    if (authRequest.current || (!force && Date.now() - lastAuthCheck.current < 5000)) return;
    lastAuthCheck.current = Date.now();
    const request = new AbortController(); authRequest.current = request;
    if (websiteSessionChanged()) invalidateWorkspace("Your website session changed. Checking access…");
    try {
      const session = await currentUser(request.signal);
      if (request.signal.aborted || authRequest.current !== request) return;
      if (!session) invalidateWorkspace("Sign in on RORO to continue.");
      else { composerMemory.useOwner(session.user.id); setUser(session.user); setNotice(""); setAccessNotice(false); }
    } catch (err) {
      if (!request.signal.aborted && authRequest.current === request) {
        if (err instanceof AuthenticationError) invalidateWorkspace(err.message);
        else if (err instanceof CopilotAccessError) { setNotice(err.message); setAccessNotice(true); }
        else setNotice("Website access is temporarily unavailable. Your draft and workspace are retained. Check your session to retry.");
      }
    } finally {
      if (authRequest.current === request) { authRequest.current = null; setChecking(false); }
    }
  }, [invalidateWorkspace]);
  useEffect(() => {
    const expired = () => invalidateWorkspace("Your website session ended. Sign in on RORO to continue.");
    const unavailable = () => setNotice("Website access is temporarily unavailable. Your draft and workspace are retained. Check your session to retry.");
    const copilotUnavailable = (event: Event) => { setNotice((event as CustomEvent<string>).detail); setAccessNotice(true); };
    const visible = () => { if (document.visibilityState === "visible") void refreshAuthentication(); };
    const focus = () => { void refreshAuthentication(); };
    const websiteChanged = () => { expired(); void refreshAuthentication(true); };
    window.addEventListener(AUTH_EXPIRED_EVENT, expired);
    window.addEventListener(AUTH_UNAVAILABLE_EVENT, unavailable);
    window.addEventListener(COPILOT_UNAVAILABLE_EVENT, copilotUnavailable);
    window.addEventListener("focus", focus);
    window.addEventListener("roro:authentication-changed", websiteChanged);
    document.addEventListener("visibilitychange", visible);
    const sessionPoll = window.setInterval(() => { if (document.visibilityState === "visible") void refreshAuthentication(); }, 60_000);
    const cookiePoll = window.setInterval(() => { if (websiteSessionChanged()) { expired(); void refreshAuthentication(); } }, 1_000);
    const initialCheck = window.setTimeout(() => { void refreshAuthentication(); }, 0);
    return () => {
      authRequest.current?.abort(); authRequest.current = null;
      clearTimeout(initialCheck);
      clearInterval(sessionPoll); clearInterval(cookiePoll);
      window.removeEventListener(AUTH_EXPIRED_EVENT, expired);
      window.removeEventListener(AUTH_UNAVAILABLE_EVENT, unavailable);
      window.removeEventListener(COPILOT_UNAVAILABLE_EVENT, copilotUnavailable);
      window.removeEventListener("focus", focus);
      window.removeEventListener("roro:authentication-changed", websiteChanged);
      document.removeEventListener("visibilitychange", visible);
      clearAuthentication();
    };
  }, [invalidateWorkspace, refreshAuthentication]);
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel("roro-auth-state");
    channel.onmessage = event => {
      if (!["signed-out", "authentication-changed"].includes(event.data?.type)) return;
      invalidateWorkspace("Your website session changed. Checking access…");
      void refreshAuthentication();
    };
    return () => channel.close();
  }, [invalidateWorkspace, refreshAuthentication]);
  useEffect(() => {
    const element = workspace.current;
    return element ? installWorkspaceViewport(element) : undefined;
  }, []);
  useEffect(() => { const request = new AbortController(); fetch(`${API_URL}/health`, { signal: request.signal }).then(response => response.ok ? response.json() : Promise.reject()).then(setHealth).catch(() => { if (!request.signal.aborted) setHealth(null); }); return () => request.abort(); }, []);
  return <div className="app-shell" ref={workspace}>
    {user ? <>
      {notice && <div className="account-notice" role="status"><p>{notice}</p><button type="button" className="ghost-button" onClick={() => void refreshAuthentication(true)}>Check website session</button></div>}
      <PrivateWorkspace key={user.id} user={user} health={health} sessionHint={sessionHint} visible={visible} />
    </> : checking ? <p className="account-notice" role="status">Checking your session…</p> : <SignIn notice={notice} accessNotice={accessNotice} onReconnect={() => void refreshAuthentication(true)} />}
  </div>;
}
