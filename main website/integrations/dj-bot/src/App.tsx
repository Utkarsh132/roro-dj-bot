import { SpokenAnswerSettings, SpokenAnswerControls } from "./SpokenAnswers";
import { useSpokenAnswers } from "./useSpokenAnswers";
import { speechMessages } from "./api";
import { ResponseFailure, canCompactRetry, compactRetry, restartBudgetedRequest, RECORDER_RELEASE_ENABLED, FILE_TRANSCRIPTION_RELEASE_ENABLED } from "./responseRecovery";
import {
  AudioLines,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  FileAudio,
  LoaderCircle,
  MessageSquareText,
  Mic,
  Plus,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Square,
  Upload,
  X,
} from "lucide-react";
import { FormEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { API_URL, AUTH_EXPIRED_EVENT, AUTH_UNAVAILABLE_EVENT, COPILOT_UNAVAILABLE_EVENT, CopilotAccessError, AuthenticationError, analyzeAudio, clearAuthentication, currentUser, getSession, listSessions, logout, streamChat, updateAnswer, cancelAnswer, websiteSessionChanged } from "./api";
import type { AuthUser, SessionSummary } from "./api";
import { AnswerText } from "./AnswerText";
import { CopilotBetaNotice } from "./BetaNotice";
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
import { requestedConversationHint, setConversationHint } from "./conversationHint";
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
type View = "chat" | "studio" | "upload" | "settings";
type Accent = "purple" | "cyan" | "orange" | "green";
type Health = { status: string; provider?: string; model?: string };

const initialMessage: Message = { id: "welcome", author: "assistant", content: "Welcome to roroDJ. Choose a role, upload a track, or record an idea and I will help you shape it." };

function Logo() {
  const [missing, setMissing] = useState(false);
  return <div className="brand">{missing ? <span className="brand-text"><em>roro</em><strong>DJ</strong></span> : <img className="brand-logo" src="/lyric-dj/logo.png" alt="roroDJ" onError={() => setMissing(true)} />}</div>;
}

function HeroLogo({ small = false }: { small?: boolean }) {
  const [missing, setMissing] = useState(false);
  if (missing) return <h1 className={`hero-name landing-name ${small ? "small" : ""}`}><em>roro</em><strong>DJ</strong></h1>;
  return <h1 className="landing-logo-wrap"><img className={`hero-logo ${small ? "small" : ""}`} src="/lyric-dj/logo-hero.png" alt="roroDJ" onError={() => setMissing(true)} /></h1>;
}

function Sidebar({ view, setView, account }: { view: View; setView: (view: View) => void; account?: React.ReactNode }) {
  const links: { id: View; label: string; icon: typeof MessageSquareText }[] = [
    { id: "chat", label: "Copilot", icon: MessageSquareText },
    { id: "studio", label: "Studio", icon: SlidersHorizontal },
    { id: "upload", label: "Upload", icon: Upload },
    { id: "settings", label: "Settings", icon: Settings2 },
  ];
  return <header className="topnav"><Logo /><nav aria-label="Main navigation">{links.map(({ id, label, icon: Icon }) => <button key={id} aria-label={label} className={view === id ? "nav-active" : ""} onClick={() => setView(id)}><Icon size={17} /><span>{label}</span></button>)}</nav>{account}</header>;
}

function Topbar({ health, showName = true }: { showName?: boolean; health: Health | null }) {
  return <div className={`hero ${showName ? "" : "hero-compact"}`}><div className="hero-actions"><span className={`connection ${health?.status === "ok" ? "online" : "offline"}`}><i />{health?.status === "ok" ? `${health.provider || "API"} connected` : "API unavailable"}</span></div>{showName && <div className="page-logo-wrap"><HeroLogo small /></div>}</div>;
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

function savedPreference(key: "rorodj-accent"): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

function requestedPreviewSession(): string | null {
  // A preview ID requests the same owner-checked API read as the conversation
  // list. It cannot restore anything before authentication or bypass ownership.
  return requestedConversationHint(window.location.href);
}

function ChatPanel({ ownerId, visible, role, setRole, studio, selectedSession, restore, onAccepted, onMissing }: {
  ownerId: string; visible: boolean; role: CreativeRole; setRole: (role: CreativeRole) => void; studio: StudioLink;
  selectedSession: string; restore: boolean; onAccepted: () => void; onMissing: () => void;
}) {
  const speech = useSpokenAnswers(ownerId, visible);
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
  useEffect(() => { scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" }); }, [messages, busy, notice]);

  async function runTurn(draft: AnswerDraft, submission: LatencySubmission = latencySubmissionTime()): Promise<void> {
    if (activeTurn.current || !mounted.current) return;
    speech.stop();
    // A retry starts a fresh active attempt; a later user Stop is not truncation.
    draft = { ...draft, incomplete: false, budgetExpired: false };
    const trace = startTurnLatencyTrace(draft.turnId, "legacy-embedded", submission.at);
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
  return <section className={`chat-layout ${started ? "started" : "landing"}`}><HeroLogo small={started} />{restoring && <p className="account-notice" role="status">Restoring conversation…</p>}{restorationFailed && <p className="error-text" role="alert">{error}</p>}<section className="chat-shell panel"><SpokenAnswerSettings speech={speech} /><div className="messages" ref={scrollRef} aria-live="polite">{messages.map(item => <article className={`message ${item.author}`} key={item.id} data-latency-answer-id={paintTargets.current.has(item.id) ? item.id : undefined}>{item.author === "assistant" && <Sparkles size={16} />}<div className="message-content"><AnswerText text={item.content} notation={item.author === "assistant"} allowTables={item.author === "assistant"} /></div>{item.tool_evidence && item.tool_evidence.length > 0 && <TheoryEvidence results={item.tool_evidence} />}{item.audio_evidence && item.audio_evidence.length > 0 && <AudioEvidenceCards evidence={item.audio_evidence} />}{item.sources && item.sources.length > 0 && <Sources sources={item.sources} />}{item.author === "assistant" && item.speech_reference && <SpokenAnswerControls speech={speech} reference={item.speech_reference} messageKey={item.id} />}</article>)}{busy && <div className="thinking"><span /><span /><span /> {({ analyzing_audio: "Uploading and measuring audio…", preparing: "Preparing…", retrieving: "Finding and checking sources…", generating: replyStarted ? "Writing…" : "Thinking…", validating: "Checking your requirements…", correcting: "Refining the answer…", continuing: "Continuing the answer…", saving: "Saving…", updating: "Updating your answer with your new instructions…", draining: "Finishing the previous draft before updating your answer…" } as Record<string, string>)[progressStage] || "Working…"}</div>}{error && <div className="error" role="alert"><CircleAlert size={17} />{error}<button onClick={() => setError("")} aria-label="Dismiss error"><X size={16} /></button></div>}</div><div className="suggestions">{suggestions.map(item => <button key={item} disabled={busy || restoring || restorationFailed} onClick={event => submit(undefined, item, latencySubmissionTime(event.timeStamp, "suggestion-click"))}>{item}</button>)}</div>{notice && <p className="steering-notice" role="status">{notice}</p>}{activeTurn.current?.queue.failed && <div className="steering-recovery"><p>Undelivered instructions are kept in order:</p><ol>{activeTurn.current.queue.pending.map(item => <li key={item.id}>{item.text}</li>)}</ol><button type="button" onClick={() => { activeTurn.current?.queue.retry(); setError(""); }}>Retry update</button></div>}{recoverable && <details className="steering-recovery" open={recoverable.incomplete || recoverable.budgetExpired || undefined}><summary>{recoverable.budgetExpired ? "Recover timed-out request" : recoverable.incomplete ? "Recover incomplete answer" : "Recover stopped or interrupted request"}</summary>{recoverable.budgetExpired && <p>This request’s time budget has ended. Check for an already saved answer, or explicitly start a new request using your normal allowance.</p>}{recoverable.incomplete && <p>The model stopped before completing the answer. No turn was saved. Your original request and updates are retained; a compact retry uses your normal allowance.</p>}<pre>{instructionText(recoverable.text, recoverable.instructions)}</pre><div>{recoverable.incomplete && <button type="button" disabled={busy || restoring || restorationFailed || !canCompactRetry(recoverable)} onClick={event => { const submission = latencySubmissionTime(event.timeStamp, "retry-click"); const next = compactRetry(recoverable); if (next) void runTurn(next, submission); }}>Retry as a compact answer</button>}<button type="button" disabled={busy || restoring || restorationFailed} onClick={event => { const submission = latencySubmissionTime(event.timeStamp, "retry-click"); void runTurn(recoverable, submission); }}>{recoverable.budgetExpired ? "Check for saved answer" : "Retry this request"}</button>{recoverable.budgetExpired && <button type="button" disabled={busy || restoring || restorationFailed} onClick={event => { const submission = latencySubmissionTime(event.timeStamp, "retry-click"); const next = restartBudgetedRequest(recoverable); if (next) void runTurn(next, submission); }}>Start a new budgeted request</button>}<button type="button" onClick={() => { const text = instructionText(recoverable.text, recoverable.instructions); const next = currentDraft.current ? `${currentDraft.current}\n\n${text}` : text; currentDraft.current = next; setMessage(next); setRecoverable(null); }}>Add to composer</button><button type="button" aria-label="Discard recovered request" onClick={() => setRecoverable(null)}>Discard</button></div></details>}{!RECORDER_RELEASE_ENABLED && <p className="account-notice voice-input-status">{FILE_TRANSCRIPTION_RELEASE_ENABLED ? "Voice: upload an existing recording. Live microphone capture is not included in this release." : "Live microphone capture and voice transcription are not included in this release."}</p>}{voice.message && <p className="account-notice voice-input-status" role={voice.phase === "failed" ? "alert" : "status"}>{voice.message}</p>}<form className="composer composer-col" onSubmit={submit}>{attached && <div className="attach-chip"><FileAudio size={15} /><span>{attached.name}</span><button type="button" aria-label="Remove attachment" onClick={() => setAttached(null)}><X size={14} /></button></div>}<textarea aria-label="Message roroDJ" disabled={restoring || restorationFailed} value={message} onChange={e => { currentDraft.current = e.target.value; setMessage(e.target.value); }} onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void submit(undefined, undefined, latencySubmissionTime(e.timeStamp, "enter-key")); } }} placeholder={voice.listening ? "Listening…" : busy ? "Add instructions to this answer…" : "Ask roroDJ anything about music…"} rows={2} /><div className="composer-bar"><div className="composer-left">{FILE_TRANSCRIPTION_RELEASE_ENABLED && <><input ref={voiceFileInput} type="file" accept=".wav,.webm,.m4a,.ogg,.mp3" aria-label="Choose a voice recording" hidden onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void voice.transcribeRecording(file); }} /><button type="button" className="tool-button" aria-label="Transcribe voice recording" title="Transcribe a voice recording locally" disabled={voice.active || restoring || restorationFailed} onClick={() => voiceFileInput.current?.click()}><FileAudio size={18} /></button></>}<input ref={fileInput} type="file" accept=".wav,.flac,.ogg,.mp3,.m4a,.aac,audio/*" hidden onChange={e => { pick(e.target.files?.[0]); e.target.value = ""; }} /><button type="button" className="tool-button" aria-label="Attach audio" title="Attach audio" disabled={busy || restoring || restorationFailed} onClick={() => fileInput.current?.click()}><Plus size={18} /></button></div><div className="composer-right"><RoleMenu role={role} setRole={setRole} />{RECORDER_RELEASE_ENABLED && <button type="button" className={`tool-button ${voice.listening ? "listening" : ""}`} aria-label={voice.label} aria-pressed={voice.active} title="Voice input" disabled={restoring || restorationFailed} onClick={() => void voice.toggle()}><Mic size={18} /></button>}{(busy || speech.active) && <button type="button" className="send-button is-stop" onClick={stop} aria-label={busy ? "Stop generating" : "Stop all speech"} title="Stop generation and speech"><Square size={15} fill="currentColor" /></button>}<button type="submit" className="send-button" onClick={event => { event.preventDefault(); void submit(undefined, undefined, latencySubmissionTime(event.timeStamp, "send-click")); }} disabled={restoring || restorationFailed || (!message.trim() && (busy || !attached))} aria-label={busy ? "Update this answer" : "Send message"} title={busy ? "Send instructions for this answer" : "Send"}><ChevronRight size={20} /></button></div></div></form></section></section>;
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
    <p>Raw uploads are removed after processing. Accepted replies retain their measured evidence; unaccepted references expire after 30 days. No transcription or instrument identification is provided.</p>
  </section><aside className="panel report-panel"><span className="eyebrow">Measured evidence</span><AnalysisReport analysis={analysis} /></aside></section>;
}

function SettingsPanel() {
  return <section className="settings-page"><section className="panel settings-card"><div className="empty-state"><Settings2 size={30} /><strong>Settings are empty</strong><p>Nothing to configure yet.</p></div></section></section>;
}

function SignIn({ notice, disabled = false, accessNotice = false, onReconnect }: { notice: string; disabled?: boolean; accessNotice?: boolean; onReconnect: () => void }) {
  return <section className="sign-in-layout"><HeroLogo small /><section className="panel sign-in-panel">
    <span className="eyebrow">Your RORO account</span><h2>Enter your music workspace.</h2>
    <p>{accessNotice ? 'Your website account remains signed in. Copilot access is managed separately; the rest of RORO remains available.'
      : 'Sign in on RORO to open your private conversations and audio tools. Your website account manages access to Lyric Lab.'}</p>
    {notice && <p className="account-notice" role="status">{notice}</p>}
    {/* This separately bundled iframe must navigate its parent, outside the Next router. */}
    {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
    {accessNotice ? <><a className="primary-button" href="/" target="_top"><ChevronRight size={18} />Return to RORO</a>
      <button className="ghost-button" onClick={onReconnect}>Check Copilot access</button></> : !disabled && <><a className="primary-button" href="/signin?next=%2Flyrics" target="_top"><ChevronRight size={18} />Sign in on RORO</a>
      <p><a href="/signup" target="_top">Create a RORO account</a> · <a href="/forgot-password" target="_top">Recover your password</a></p>
      <button className="ghost-button" onClick={onReconnect}>Check website session</button></>}
  </section></section>;
}

function PrivateWorkspace({ user, onSignOut, health }: {
  user: AuthUser; onSignOut: () => void; health: Health | null;
}) {
  const [view, setView] = useState<View>("chat");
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
  const [initializing, setInitializing] = useState(() => Boolean(requestedPreviewSession()));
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
    const preview = requestedPreviewSession() || latestComposerSession(user.id);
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
  }, [refreshSessions, user.id]);
  const account = <details className="account-menu"><summary aria-label={`Account ${user.username}`}>{user.username}<ChevronDown size={14} /></summary><div className="account-menu-content"><span>Signed in on RORO as <strong>{user.username}</strong></span><a className="ghost-button" href="/app/settings" target="_top">Manage RORO account</a><button className="ghost-button" onClick={onSignOut}>Sign out</button></div></details>;
  return <><Sidebar view={view} setView={selectView} account={account} /><main>
    <Topbar health={health} showName={view !== "chat"} />
    <CopilotBetaNotice />
    <section className="conversation-toolbar" aria-label="Your conversations">
      <details className="conversation-menu"><summary>Conversations {listBusy && <LoaderCircle className="spin" size={14} />}<ChevronDown size={14} /></summary><div className="conversation-menu-content">
        <div className="conversation-menu-heading"><strong>Your conversations</strong><button className="ghost-button" disabled={listBusy} onClick={() => void refreshSessions()}>Refresh</button></div>
        {sessions.length === 0 && <p>{listBusy ? "Loading…" : "No saved conversations yet."}</p>}
        {sessions.map(session => <button className={`conversation-item ${restore && session.id === sessionId ? "selected" : ""}`} key={session.id} onClick={event => { setAnalysis(null); setStudioFile(null); setConversationHint(session.id); setSessionId(session.id); setConversationRevision(value => value + 1); setRestore(true); setNotice(""); setView("chat"); event.currentTarget.closest("details")?.removeAttribute("open"); }}><strong>{ROLES.find(item => item.id === session.role)?.label || "Music"} conversation</strong><small>{new Date(session.updated_at).toLocaleString()} · {session.message_count} messages</small></button>)}
        {hasMore && <button className="ghost-button" disabled={listBusy} onClick={() => void refreshSessions(sessions.length)}>Load more</button>}
      </div></details><button className="ghost-button" onClick={() => { setNotice(""); newConversation(); }} disabled={initializing}><Plus size={15} />New conversation</button>
    </section>
    {notice && <p className="account-notice" role="status">{notice}</p>}
    {initializing ? <p className="account-notice" role="status">Checking your conversation…</p> : <div hidden={view !== "chat"}><ChatPanel visible={view === "chat"} ownerId={user.id} key={`${user.id}:${sessionId}:${conversationRevision}`} role={role} setRole={setRole} selectedSession={sessionId} restore={restore} onAccepted={accepted} onMissing={missingConversation} studio={{ opened: studioOpened, file: studioFile, analysis, live: studioLive }} /></div>}
    <div hidden={view !== "studio"}><StudioPanel visible={view === "studio"} file={studioFile} setFile={file => { setAnalysis(null); setStudioFile(file); }} onLive={updateStudioLive} /></div>
    {view === "upload" && <UploadPanel analysis={analysis} setAnalysis={setAnalysis} setStudioFile={setStudioFile} />}
    {view === "settings" && <SettingsPanel />}
    <section className="floating-report panel"><span className="eyebrow">Latest signal report</span><AnalysisReport analysis={analysis} /></section>
  </main></>;
}

export default function App() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [checking, setChecking] = useState(true);
  const [signingOut, setSigningOut] = useState(false);
  const [notice, setNotice] = useState("");
  const [accessNotice, setAccessNotice] = useState(false);
  const [logoutUnconfirmed, setLogoutUnconfirmed] = useState(false);
  const accountChannel = useRef<BroadcastChannel | null>(null);
  const authRequest = useRef<AbortController | null>(null);
  const lastAuthCheck = useRef(0);
  const logoutPending = useRef(false);
  const [accent] = useState<Accent>(() => (savedPreference("rorodj-accent") as Accent) || "cyan");
  const [health, setHealth] = useState<Health | null>(null);
  const invalidateWorkspace = useCallback((message: string) => {
    composerMemory.clear();
    setConversationHint(null); clearAuthentication(); setUser(null); setNotice(message); setAccessNotice(false);
  }, []);
  const refreshAuthentication = useCallback(async (force = false) => {
    if (logoutPending.current) return;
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
    try { localStorage.removeItem("rorodj.active-session.v1"); } catch { /* storage unavailable */ }
    const expired = () => invalidateWorkspace("Your website session ended. Sign in on RORO to continue.");
    const unavailable = () => setNotice("Website access is temporarily unavailable. Your draft and workspace are retained. Check your session to retry.");
    const copilotUnavailable = (event: Event) => { setNotice((event as CustomEvent<string>).detail); setAccessNotice(true); };
    const visible = () => { if (document.visibilityState === "visible") void refreshAuthentication(); };
    const focus = () => { void refreshAuthentication(); };
    const parentMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || event.source !== window.parent || event.data?.type !== "roro:authentication-changed") return;
      expired(); void refreshAuthentication();
    };
    window.addEventListener(AUTH_EXPIRED_EVENT, expired);
    window.addEventListener(AUTH_UNAVAILABLE_EVENT, unavailable);
    window.addEventListener(COPILOT_UNAVAILABLE_EVENT, copilotUnavailable);
    window.addEventListener("focus", focus);
    window.addEventListener("message", parentMessage);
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
      window.removeEventListener("message", parentMessage);
      document.removeEventListener("visibilitychange", visible);
      clearAuthentication();
    };
  }, [invalidateWorkspace, refreshAuthentication]);
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel("roro-auth-state"); accountChannel.current = channel;
    channel.onmessage = event => {
      if (!["signed-out", "authentication-changed"].includes(event.data?.type)) return;
      invalidateWorkspace("Your website session changed. Checking access…");
      void refreshAuthentication();
    };
    return () => { accountChannel.current = null; channel.close(); };
  }, [invalidateWorkspace, refreshAuthentication]);
  const signOut = async () => {
    logoutPending.current = true;
    authRequest.current?.abort(); authRequest.current = null;
    invalidateWorkspace("Signing out of RORO…"); setSigningOut(true);
    try {
      await logout(); setNotice("You are signed out of RORO."); setLogoutUnconfirmed(false);
      accountChannel.current?.postMessage({ type: "signed-out" });
      window.parent.postMessage({ type: "roro:authentication-changed" }, window.location.origin);
      window.top?.location.assign("/");
    } catch { setNotice("Sign-out could not be confirmed. Reconnect and retry sign out."); setLogoutUnconfirmed(true); }
    finally { setSigningOut(false); }
  };
  useEffect(() => {
    let frame = 0;
    const move = (event: PointerEvent) => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => { document.documentElement.style.setProperty("--mx", `${event.clientX}px`); document.documentElement.style.setProperty("--my", `${event.clientY}px`); }); };
    window.addEventListener("pointermove", move);
    return () => { window.removeEventListener("pointermove", move); cancelAnimationFrame(frame); };
  }, []);
  useEffect(() => { document.documentElement.dataset.accent = accent; try { localStorage.setItem("rorodj-accent", accent); } catch { /* nonessential visual preference */ } }, [accent]);
  useEffect(() => { const request = new AbortController(); fetch(`${API_URL}/health`, { signal: request.signal }).then(response => response.ok ? response.json() : Promise.reject()).then(setHealth).catch(() => { if (!request.signal.aborted) setHealth(null); }); return () => request.abort(); }, []);
  return <div className="app-shell"><div className="ticker" aria-hidden="true"><div>{Array.from({ length: 2 }, (_, index) => <span key={index}>ASK THE BOT / ANALYZE A TRACK / BPM + KEY / MIX FEEDBACK / RECORD AN IDEA / DJ SET PLANNING / VOCAL COACHING / </span>)}</div></div>
    {user ? <>{notice && <div className="account-notice" role="status"><p>{notice}</p><button className="ghost-button" onClick={() => void refreshAuthentication(true)}>Check website session</button></div>}<PrivateWorkspace key={user.id} user={user} onSignOut={() => void signOut()} health={health} /></> : <><header className="topnav"><Logo /></header><main>{checking ? <p className="account-notice" role="status">Checking your session…</p> : <><SignIn notice={notice} accessNotice={accessNotice} disabled={signingOut || logoutUnconfirmed} onReconnect={() => void refreshAuthentication(true)} />{logoutUnconfirmed && <button className="ghost-button logout-retry" disabled={signingOut} onClick={() => void signOut()}>Retry sign out</button>}</>}</main></>}
  </div>;
}
