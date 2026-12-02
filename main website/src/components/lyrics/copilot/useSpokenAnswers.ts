import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { currentUser, speechAvailability, createSpeech, getSpeechJob, getSpeechAudio, cancelSpeechJob, cancelSpeechRequest } from "./api";
import type { ConversationMode } from "./SpeechStage";
import { SPEECH_AUTH_RESET_EVENT, SpeechPlayback, type SpeechReference, type SpeechState, type SpeechVoice } from "./speechOutput";

type Preferences = { enabled: boolean; voice: SpeechVoice };
const defaults: Preferences = { enabled: false, voice: "female" };
const preferenceKey = (owner: string) => `rorodj:speech-preferences:${owner}`;
export function readSpeechPreferences(owner: string): Preferences {
  try {
    const value = JSON.parse(sessionStorage.getItem(preferenceKey(owner)) || "null");
    return value && typeof value.enabled === "boolean" && ["female", "male"].includes(value.voice)
      ? { enabled: value.enabled, voice: value.voice } : { ...defaults };
  } catch { return { ...defaults }; }
}
export function writeSpeechPreferences(owner: string, value: Preferences) {
  try { sessionStorage.setItem(preferenceKey(owner), JSON.stringify(value)); } catch { /* Storage may be unavailable. */ }
}
const modeKey = (owner: string) => `rorodj:speech-mode:${owner}`;
export function readConversationMode(owner: string): ConversationMode {
  try { return sessionStorage.getItem(modeKey(owner)) === "speech" ? "speech" : "text"; }
  catch { return "text"; }
}
export function writeConversationMode(owner: string, mode: ConversationMode) {
  try { sessionStorage.setItem(modeKey(owner), mode); }
  catch { /* Storage may be unavailable. */ }
}
export function clearSpeechPreferences() {
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i); if (key?.startsWith("rorodj:speech-preferences:") || key?.startsWith("rorodj:speech-mode:")) sessionStorage.removeItem(key);
    }
  } catch { /* No private answer text is ever stored. */ }
}

// Deliberately use the dedicated speech budget, never the chat/auth-me limiter.
export async function authorizeSpeechJob(id: string, signal: AbortSignal): Promise<boolean> {
  const job = await getSpeechJob(id, signal);
  return job.job_id === id && job.state !== "failed" && job.state !== "cancelled";
}

export function useSpokenAnswers(ownerId: string, visible: boolean, speechMode = false) {
  const [preferences, setPreferences] = useState<Preferences>({ ...defaults });
  const preferencesRef = useRef<Preferences>({ ...defaults });
  const [available, setAvailable] = useState(false);
  const [checkingAvailability, setCheckingAvailability] = useState(true);
  const availabilityRequest = useRef<AbortController | null>(null);
  const [availabilityMessage, setAvailabilityMessage] = useState("Checking local speech…");
  const [state, setState] = useState<SpeechState>({ phase: "idle", messageKey: null, message: "", chunkIndex: 0, voice: "female" });
  const mounted = useRef(true);
  const [controller] = useState(() => new SpeechPlayback({
    create: createSpeech, status: getSpeechJob, audio: getSpeechAudio, cancel: cancelSpeechJob, cancelRequest: cancelSpeechRequest,
    // Fresh owner/session check continues even for fully synthesized playback.
    authorize: authorizeSpeechJob,
  }, () => {}));
  const seen = useRef(new Set<string>());
  // A stream can finish after controls have changed. Its saved-turn callback
  // must use the latest committed visibility, mode and availability.
  const playbackContext = useRef({ visible, speechMode, available });
  useLayoutEffect(() => {
    playbackContext.current = { visible, speechMode, available };
    controller.setAnalysisEnabled(visible && speechMode);
    if (!visible) controller.stop();
  }, [visible, speechMode, available, controller]);
  useEffect(() => {
    mounted.current = true;
    const unsubscribe = controller.subscribe(setState);
    const request = new AbortController();
    // Hydrate only this owner's non-content settings after client mount.
    queueMicrotask(() => {
      if (request.signal.aborted) return;
      const stored = readSpeechPreferences(ownerId); preferencesRef.current = stored; setPreferences(stored);
    });
    void speechAvailability(request.signal).then(status => {
      if (request.signal.aborted) return;
      setAvailable(status.available); setAvailabilityMessage(status.available ? "English · AI-generated speech" : "Speech is unavailable. Text chat remains available.");
    }).catch(() => {
      if (!request.signal.aborted) {
        setAvailable(false);
        setAvailabilityMessage("Speech is unavailable. Text chat remains available.");
      }
    }).finally(() => { if (!request.signal.aborted) setCheckingAvailability(false); });
    const stop = () => controller.stop();
    const stopWhenHidden = () => { if (document.hidden) stop(); };
    const reset = () => { clearSpeechPreferences(); controller.stop(); preferencesRef.current = { ...defaults }; setPreferences({ ...defaults }); };
    window.addEventListener("pagehide", stop);
    document.addEventListener("visibilitychange", stopWhenHidden);
    window.addEventListener("rorodj:auth-expired", reset);
    window.addEventListener(SPEECH_AUTH_RESET_EVENT, reset);
    window.addEventListener("rorodj:auth-unavailable", stop);
    window.addEventListener("rorodj:copilot-unavailable", stop);
    return () => {
      mounted.current = false; unsubscribe(); request.abort(); availabilityRequest.current?.abort(); controller.stop();
      window.removeEventListener("pagehide", stop);
      document.removeEventListener("visibilitychange", stopWhenHidden);
      window.removeEventListener("rorodj:auth-expired", reset);
      window.removeEventListener(SPEECH_AUTH_RESET_EVENT, reset);
      window.removeEventListener("rorodj:auth-unavailable", stop);
      window.removeEventListener("rorodj:copilot-unavailable", stop);
    };
  }, [ownerId, controller]);
  const checkAvailability = useCallback(async () => {
    if (availabilityRequest.current) return;
    const request = new AbortController(); availabilityRequest.current = request; setCheckingAvailability(true);
    try {
      const identity = await currentUser(request.signal);
      if (identity?.user.id !== ownerId) throw new Error("Website session changed");
      const result = await speechAvailability(request.signal);
      if (!request.signal.aborted && mounted.current) {
        setAvailable(result.available); setAvailabilityMessage(result.available ? "English · AI-generated speech" : "Speech is unavailable. Text chat remains available.");
      }
    } catch {
      if (!request.signal.aborted && mounted.current) { setAvailable(false); setAvailabilityMessage("Speech is unavailable. Text chat remains available."); }
    } finally {
      if (availabilityRequest.current === request) availabilityRequest.current = null;
      if (mounted.current) setCheckingAvailability(false);
    }
  }, [ownerId]);
  const setEnabled = useCallback((enabled: boolean) => {
    const next = { ...preferencesRef.current, enabled }; preferencesRef.current = next; setPreferences(next); writeSpeechPreferences(ownerId, next);
    if (!enabled) controller.stop();
  }, [ownerId, controller]);
  const setVoice = useCallback((voice: SpeechVoice) => {
    controller.stop();
    const next = { ...preferencesRef.current, voice }; preferencesRef.current = next; setPreferences(next); writeSpeechPreferences(ownerId, next);
  }, [ownerId, controller]);
  const play = useCallback((reference: SpeechReference, key: string) => {
    if (playbackContext.current.available && playbackContext.current.visible && !document.hidden) {
      void controller.start(reference, preferencesRef.current.voice, key);
    }
  }, [controller]);
  const accepted = useCallback((reference: SpeechReference, key: string) => {
    // Invoked by the accepted/saved callback only; restoration never calls it.
    const turn = `${reference.session_id}:${reference.client_turn_id}`;
    if (seen.current.has(turn)) return;
    seen.current.add(turn); if (seen.current.size > 100) seen.current.delete(seen.current.values().next().value!);
    const context = playbackContext.current;
    if ((context.speechMode || preferencesRef.current.enabled) && context.available && context.visible && !document.hidden) {
      void controller.start(reference, preferencesRef.current.voice, key);
    }
  }, [controller]);
  const readSpectrum = useCallback((target: Uint8Array<ArrayBuffer>) => controller.readSpectrum(target), [controller]);
  return { ...preferences, available, availabilityMessage, state, readSpectrum, active: ["preparing", "playing", "paused", "blocked"].includes(state.phase),
    setEnabled, setVoice, play, accepted, checkingAvailability, checkAvailability, stop: () => controller.stop(), pause: () => controller.pause(), resume: () => { void controller.resume(); } };
}
export type SpokenAnswers = ReturnType<typeof useSpokenAnswers>;
