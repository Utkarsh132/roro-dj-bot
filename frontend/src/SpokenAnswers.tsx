import type { SpeechReference, SpeechVoice } from "./speechOutput";
import type { SpokenAnswers } from "./useSpokenAnswers";

export function SpokenAnswerSettings({ speech }: { speech: SpokenAnswers }) {
  return <section className="spoken-answer-settings" aria-label="Spoken answers">
    <label className="spoken-toggle"><input type="checkbox" checked={speech.enabled} disabled={!speech.available} onChange={event => speech.setEnabled(event.target.checked)} />Speak new answers</label>
    <label className="spoken-voice">Voice <select aria-label="Spoken answer voice" value={speech.voice} onChange={event => speech.setVoice(event.target.value as SpeechVoice)}>
      <option value="female">RORO Female</option><option value="male">RORO Male</option>
    </select></label>
    <small>{speech.availabilityMessage}</small>
    {!speech.available && <button type="button" disabled={speech.checkingAvailability} onClick={() => { void speech.checkAvailability(); }}>Check speech availability</button>}
    {speech.state.phase === "failed" && <span className="spoken-global-error" role="status">{speech.state.message}</span>}
  </section>;
}

export function SpokenAnswerControls({ speech, reference, messageKey }: { speech: SpokenAnswers; reference: SpeechReference; messageKey: string }) {
  const current = speech.state.messageKey === messageKey;
  const phase = current ? speech.state.phase : "idle";
  const active = current && speech.active;
  return <div className="spoken-answer-controls" aria-label="Answer speech" data-speech-phase={phase}>
    {phase === "paused" || phase === "blocked" ? <button type="button" onClick={speech.resume} aria-label={phase === "blocked" ? "Play spoken answer" : "Resume spoken answer"}>{phase === "blocked" ? "Play / enable audio" : "Resume"}</button>
      : active ? <button type="button" onClick={speech.pause} aria-label="Pause spoken answer">Pause</button>
      : <button type="button" disabled={!speech.available} onClick={() => speech.play(reference, messageKey)} aria-label={phase === "failed" ? "Retry spoken answer" : "Play spoken answer"}>{phase === "ready" ? "Replay" : phase === "failed" ? "Retry speech" : "Play answer"}</button>}
    {active && <button type="button" onClick={speech.stop} aria-label="Stop spoken answer">Stop audio</button>}
    <small>AI-generated speech</small>
    {current && speech.state.message && <span role="status">{speech.state.message}</span>}
  </div>;
}
