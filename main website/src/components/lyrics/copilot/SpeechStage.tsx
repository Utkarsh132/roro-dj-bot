import { useId, type ReactNode } from "react";
import { Mars, Play, Venus } from "lucide-react";
import type { SpeechPhase, SpeechReference, SpeechVoice } from "./speechOutput";
import type { SpokenAnswers } from "./useSpokenAnswers";
import { SpeechWaveform } from "./SpeechWaveform";
import "./SpeechStage.css";

export type ConversationMode = "text" | "speech";

const MODES: ReadonlyArray<{ value: ConversationMode; label: string }> = [
  { value: "text", label: "Text" },
  { value: "speech", label: "Speech" },
];

export function ConversationModeSwitch({ mode, onChange }: {
  mode: ConversationMode;
  onChange: (mode: ConversationMode) => void;
}) {
  const group = useId();
  return (
    <div className="conversation-mode" role="radiogroup" aria-label="Response mode">
      {MODES.map(({ value, label }) => (
        <label key={value} className="conversation-mode-option">
          <input
            type="radio"
            name={group}
            value={value}
            checked={mode === value}
            onChange={() => onChange(value)}
          />
          <span>{label}</span>
        </label>
      ))}
    </div>
  );
}

type StageAnswer = {
  id: string;
  reference?: SpeechReference;
};

type StagePhase = SpeechPhase | "thinking" | "checking" | "unavailable";

const STATE_LABELS: Record<StagePhase, string> = {
  idle: "Ready",
  thinking: "Thinking",
  checking: "Checking speech",
  unavailable: "Speech unavailable",
  preparing: "Preparing speech",
  playing: "Speaking",
  paused: "Paused",
  blocked: "Select Play to enable audio",
  ready: "Finished",
  failed: "Couldn’t play speech",
};

const VOICES = [
  { value: "female", label: "Female voice", Icon: Venus },
  { value: "male", label: "Male voice", Icon: Mars },
] as const;

function VoiceSelector({ voice, onChange }: {
  voice: SpeechVoice;
  onChange: (voice: SpeechVoice) => void;
}) {
  const group = useId();
  return (
    <div className="speech-voice-selector" role="radiogroup" aria-label="Spoken answer voice">
      {VOICES.map(({ value, label, Icon }) => (
        <label key={value} className="speech-voice-option">
          <input
            type="radio"
            name={group}
            value={value}
            checked={voice === value}
            onChange={() => onChange(value)}
            aria-label={label}
          />
          <span className="speech-voice-icon" aria-hidden="true"><Icon size={20} /></span>
          <span className="speech-voice-tooltip" aria-hidden="true">{label}</span>
        </label>
      ))}
    </div>
  );
}

export function SpeechStage({
  speech, busy, answer, showTranscript, onToggleTranscript, onTextMode, children, visible = true,
}: {
  speech: SpokenAnswers;
  busy: boolean;
  visible?: boolean;
  answer?: StageAnswer | null;
  showTranscript: boolean;
  onToggleTranscript: () => void;
  onTextMode: () => void;
  children?: ReactNode;
}) {
  const phase = answer && speech.state.messageKey === answer.id ? speech.state.phase : "idle";
  const active = phase === "playing" || phase === "preparing" || phase === "paused" || phase === "blocked";
  const status = active ? phase : busy ? "thinking" : speech.checkingAvailability ? "checking"
    : !speech.available ? "unavailable" : phase;
  const waveformPhase = status === "playing" ? "playing"
    : status === "thinking" || status === "preparing" ? "preparing" : "rest";
  const reference = answer?.reference;
  const action = phase === "paused" ? { label: "Resume", handler: speech.resume }
    : status === "failed" && answer && reference
      ? { label: "Retry speech", handler: () => speech.play(reference, answer.id) }
      : null;
  const showActions = action || status === "blocked" || status === "unavailable" || status === "failed" || answer;

  return (
    <section className="speech-stage" aria-label="Spoken conversation" data-speech-phase={status}>
      <div className="speech-stage-main">
        <p className="speech-stage-status" role="status">{STATE_LABELS[status]}</p>
        <SpeechWaveform phase={waveformPhase} readSpectrum={speech.readSpectrum} visible={visible} />
        <VoiceSelector voice={speech.voice} onChange={speech.setVoice} />
      </div>

      {children != null && <div className="speech-stage-results">{children}</div>}

      {showActions && (
        <div className="speech-stage-actions">
          {action && <button type="button" className="speech-stage-primary" onClick={action.handler}>{action.label}</button>}
          {status === "blocked" && (
            <button type="button" className="speech-stage-primary speech-stage-play" onClick={speech.resume}
              aria-label="Play spoken answer" title="Play spoken answer">
              <Play size={17} fill="currentColor" aria-hidden="true" />
            </button>
          )}
          {status === "unavailable" && (
            <button type="button" onClick={() => { void speech.checkAvailability(); }}>Retry speech availability</button>
          )}
          {(status === "unavailable" || status === "failed") && <button type="button" onClick={onTextMode}>Use Text mode</button>}
          {answer && (
            <button type="button" aria-expanded={showTranscript} onClick={onToggleTranscript}>
              {showTranscript ? "Hide transcript" : "Show transcript"}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
