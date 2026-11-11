import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { VoiceInputController, type VoiceOptions, type VoiceSnapshot } from "./voiceInput";

/** Composer integration keeps the latest draft callbacks without restarting capture. */
export function useVoiceInput(options: Omit<VoiceOptions, "onState"> & { enabled?: boolean }) {
  const current = useRef(options);
  useLayoutEffect(() => { current.current = options; });
  const [snapshot, setSnapshot] = useState<VoiceSnapshot>({ phase: "idle", message: "" });
  const controller = useRef<VoiceInputController | null>(null);
  const getController = () => controller.current ?? (controller.current = new VoiceInputController({
    availability: signal => current.current.availability(signal),
    transcribe: (audio, signal) => current.current.transcribe(audio, signal),
    getDraft: () => current.current.getDraft(),
    setDraft: value => current.current.setDraft(value), onState: setSnapshot,
  }));
  useEffect(() => {
    if (options.enabled === false && controller.current?.active) controller.current.cancel();
  }, [options.enabled]);
  useEffect(() => {
    const voice = getController();
    const stop = () => voice.cancel();
    const hidden = () => { if (document.visibilityState === "hidden") stop(); };
    window.addEventListener("pagehide", stop);
    window.addEventListener("rorodj:auth-expired", stop);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("pagehide", stop);
      window.removeEventListener("rorodj:auth-expired", stop);
      document.removeEventListener("visibilitychange", hidden);
      voice.dispose();
      controller.current = null;
    };
  }, []);
  const active = ["permission", "listening", "transcribing"].includes(snapshot.phase);
  return { ...snapshot, active, listening: snapshot.phase === "listening",
    label: snapshot.phase === "listening" ? "Stop voice input and transcribe" : active ? "Cancel voice input" : "Start voice input",
    toggle: () => options.enabled === false ? undefined : getController().toggle(), cancel: () => controller.current?.cancel(),
    transcribeRecording: (recording: Blob) => options.enabled === false ? undefined : getController().transcribeRecording(recording),
  };
}
