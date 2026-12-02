import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ConversationModeSwitch, SpeechStage } from "./SpeechStage";
import type { SpeechPhase } from "./speechOutput";
import type { SpokenAnswers } from "./useSpokenAnswers";

const savedAnswer = {
  id: "answer-1",
  reference: { session_id: "conversation-1", message_id: 1 },
};

function speechController(phase: SpeechPhase = "idle", overrides: Partial<SpokenAnswers> = {}): SpokenAnswers {
  return {
    enabled: false,
    available: true,
    availabilityMessage: "English · AI-generated speech",
    checkingAvailability: false,
    voice: "female",
    state: { phase, messageKey: savedAnswer.id, message: "", chunkIndex: 0, voice: "female" },
    active: ["preparing", "playing", "paused", "blocked"].includes(phase),
    setEnabled: vi.fn(),
    setVoice: vi.fn(),
    play: vi.fn(),
    accepted: vi.fn(),
    stop: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    readSpectrum: vi.fn(() => false),
    checkAvailability: vi.fn(),
    ...overrides,
  };
}

const defaultProps = {
  answer: savedAnswer,
  busy: false,
  showTranscript: false,
  onToggleTranscript: vi.fn(),
  onTextMode: vi.fn(),
};

describe("conversation presentation controls", () => {
  it("renders a native keyboard-operable choice with one active mode", () => {
    const change = vi.fn();
    const markup = renderToStaticMarkup(<ConversationModeSwitch mode="speech" onChange={change} />);
    expect(markup).toContain('role="radiogroup" aria-label="Response mode"');
    expect(markup.match(/type="radio"/g)).toHaveLength(2);
    expect(markup.match(/checked=""/g)).toHaveLength(1);
    expect(markup).toMatch(/<input(?=[^>]*value="speech")(?=[^>]*checked="")[^>]*>/);
    expect(change).not.toHaveBeenCalled();
  });

  it.each(["female", "male"] as const)("uses icon-only named radios with %s selected", voice => {
    const controller = speechController("idle", { voice });
    const markup = renderToStaticMarkup(<SpeechStage {...defaultProps} speech={controller} />);
    expect(markup).toContain('role="radiogroup" aria-label="Spoken answer voice"');
    expect(markup.match(/type="radio"/g)).toHaveLength(2);
    expect(markup.match(/checked=""/g)).toHaveLength(1);
    expect(markup).toMatch(new RegExp(`<input(?=[^>]*value="${voice}")(?=[^>]*checked="")[^>]*>`));
    const labels = [...markup.matchAll(/aria-label="(Female voice|Male voice)"/g)].map(match => match[1]);
    expect(labels).toEqual(["Female voice", "Male voice"]);
    expect(markup).toContain('aria-hidden="true">Female voice');
    expect(markup).toContain('aria-hidden="true">Male voice');
    expect(markup).toContain("lucide-venus");
    expect(markup).toContain("lucide-mars");
    expect(markup).not.toMatch(/<select|RORO Female|RORO Male/);
    expect(controller.setVoice).not.toHaveBeenCalled();
  });

  it.each([
    ["preparing", "Preparing speech", "preparing", null],
    ["playing", "Speaking", "playing", null],
    ["paused", "Paused", "rest", "Resume"],
    ["ready", "Finished", "rest", null],
  ] as const)("represents %s with the current playback state", (phase, status, waveform, action) => {
    const markup = renderToStaticMarkup(<SpeechStage {...defaultProps} speech={speechController(phase)} />);
    expect(markup).toContain(`role="status">${status}</p>`);
    expect(markup).toContain(`data-waveform-phase="${waveform}"`);
    if (action) expect(markup).toContain(`>${action}</button>`);
    else expect(markup).not.toContain("speech-stage-primary");
    expect(markup).not.toContain("Stop audio");
    if (phase !== "playing") expect(markup).not.toContain('role="status">Speaking');
  });

  it("keeps restored history quiet and offers the transcript without another playback control", () => {
    const controller = speechController();
    const markup = renderToStaticMarkup(<SpeechStage {...defaultProps} speech={controller} />);
    expect(markup).not.toContain("speech-stage-results");
    expect(markup).not.toContain("speech-stage-primary");
    expect(markup).not.toContain("Play answer");
    expect(markup).not.toContain("AI-generated speech");
    expect(markup).toContain('aria-expanded="false">Show transcript');
    expect(controller.play).not.toHaveBeenCalled();
    expect(controller.accepted).not.toHaveBeenCalled();
  });

  it("renders the visual result without making it a live narration region", () => {
    const markup = renderToStaticMarkup(
      <SpeechStage {...defaultProps} speech={speechController()}>
        <ol><li>Song title — Artist</li></ol>
      </SpeechStage>,
    );
    expect(markup).toContain('<div class="speech-stage-results"><ol><li>Song title — Artist</li>');
    expect(markup).not.toContain("<summary>Sources");
    expect(markup.match(/role="status"/g)).toHaveLength(1);
    expect(markup).not.toContain("aria-live");
  });

  it("offers one accessible Play icon only when autoplay is blocked", () => {
    const controller = speechController("blocked");
    const markup = renderToStaticMarkup(<SpeechStage {...defaultProps} speech={controller} />);
    expect(markup).toContain("Select Play to enable audio");
    expect(markup).toContain('data-waveform-phase="rest"');
    expect(markup.match(/aria-label="Play spoken answer" title="Play spoken answer"/g)).toHaveLength(1);
    expect(markup).toMatch(/title="Play spoken answer"><svg[^>]*aria-hidden="true"/);
    expect(markup).not.toContain("Stop audio");
    expect(markup).not.toContain("Speaking");
    expect(controller.resume).not.toHaveBeenCalled();
  });

  it("shows retry and separate Text or transcript fallback if synthesis fails", () => {
    const markup = renderToStaticMarkup(<SpeechStage {...defaultProps} speech={speechController("failed")} />);
    expect(markup).toContain("Couldn’t play speech");
    expect(markup).toContain('data-waveform-phase="rest"');
    expect(markup).toContain("Retry speech");
    expect(markup).toContain("Use Text mode");
    expect(markup).toContain("Show transcript");
    expect(markup).not.toContain("Stop audio");
  });

  it("keeps the transcript available when a saved answer has no playable reference", () => {
    const markup = renderToStaticMarkup(
      <SpeechStage {...defaultProps} showTranscript answer={{ id: "history" }} speech={speechController("idle", { available: false })} />,
    );
    expect(markup).toContain("Speech unavailable");
    expect(markup).toContain("Retry speech availability");
    expect(markup).toContain("Use Text mode");
    expect(markup).toContain('aria-expanded="true">Hide transcript');
    expect(markup).not.toContain("Play answer");
  });

  it("reflects a pending text request and ignores stale playback from a different answer", () => {
    const controller = speechController("playing", { state: {
      phase: "playing", messageKey: "old-answer", message: "", chunkIndex: 0, voice: "female",
    } });
    const markup = renderToStaticMarkup(<SpeechStage {...defaultProps} busy speech={controller} />);
    expect(markup).toContain('role="status">Thinking');
    expect(markup).toContain('data-waveform-phase="preparing"');
    expect(markup).not.toContain("Speaking");
    expect(markup).not.toContain("Play answer");
  });

  it("passes outer visibility through even during active audio", () => {
    const markup = renderToStaticMarkup(
      <SpeechStage {...defaultProps} visible={false} speech={speechController("playing")} />,
    );
    expect(markup).toContain('data-waveform-phase="playing" hidden="" aria-hidden="true"');
  });
});
