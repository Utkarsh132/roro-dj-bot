import { describe, expect, it } from "vitest";
import { projectSpeechVisuals } from "./speechProjection";
import type { AudioEvidence, TheoryResult } from "./types";

const project = (content: string, request: string, previous?: string) =>
  projectSpeechVisuals({ content }, request, previous).blocks;

describe("spoken answer visuals", () => {
  it("has no default card for an explanation, including a list of reasons", () => {
    const content = "Mono can help diagnose a mix.\n\n1. Listen for masking first.\n2. Compare at matched level.";
    expect(project(content, "Explain why mono references can help a mix.")).toEqual([]);
  });

  it("uses song identities and supported year without projecting criteria or reasons", () => {
    const content = "These are personal picks for cultural reach and musical character, not a chart ranking.\n\n"
      + "1. **Blinding Lights** — The Weeknd: The synth hook is memorable.\n\n"
      + "2. **Say So by Doja Cat** — A disco feel gives it a distinct groove.\n"
      + "3. “Don't Start Now” by Dua Lipa (2019) — It crossed over into 2020.\n\n"
      + "My criteria were subjective. [WEB1]";
    const accepted = { content };
    expect(projectSpeechVisuals(accepted, "Give me the best songs of 2020 and explain why you chose them.").blocks).toEqual([
      { kind: "recommendations", markdown: "1. **Blinding Lights** — The Weeknd\n2. **Say So by Doja Cat**\n3. “Don't Start Now” by Dua Lipa (2019)" },
    ]);
    expect(accepted.content).toBe(content);
  });

  it("does not publish a partial or guessed recommendation list", () => {
    expect(project("1. **First track** by An Artist — Reason.\n2. The second depends on what you like.", "Recommend two tracks.")).toEqual([]);
  });

  it("keeps exact release year and rank cells while removing an unsolicited reason column", () => {
    const content = "Personal selection.\n\n| Rank | Song | Artist | Year | Reason |\n| ---: | --- | --- | ---: | --- |\n| 2 | One \\| Two | Unit `A|B` | 2020 | Voice only. |";
    expect(project(content, "List songs of 2020 in a table and explain your reasons.")).toEqual([
      { kind: "recommendations", markdown: "| Rank | Song | Artist | Year |\n| ---: | --- | --- | ---: |\n| 2 | One \\| Two | Unit `A|B` | 2020 |" },
    ]);
    expect(project(content, "List songs of 2020. Put the reasons in the table.")[0]).toMatchObject({ kind: "table", markdown: expect.stringContaining("Voice only.") });
  });

  it("contains a requested comparison table and leaves its interpretation in narration", () => {
    const content = "| Technique | Result |\n| --- | --- |\n| Sidechain | Dynamic space |\n| EQ | Fixed tonal change |\n\nThe choice depends on overlap.";
    const [block] = project(content, "Compare EQ and sidechain in a table and tell me what you think.");
    expect(block.kind).toBe("table");
    expect(block.markdown).toContain("| EQ | Fixed tonal change |");
    expect(block.markdown).not.toContain("The choice depends");
    expect(project("```markdown\n" + content + "\n```", "Show the comparison table.")).toEqual([]);
  });

  it("shows the complete marked lyric draft and keeps feedback out of its lines", () => {
    const content = "Here's the rewrite.\n\n### Verse 1\nYou dance in pale blue light\nYou let the train pass by\n\n[Chorus]\nYou keep the window wide\nYou leave the lights outside\n\n**Feedback:**\nThe imagery preserves the scene.";
    expect(project(content, "Rewrite the chorus and verse. Show the full lyrics.")).toEqual([
      { kind: "lyrics", markdown: "**Verse 1**\nYou dance in pale blue light\nYou let the train pass by\n\n**Chorus**\nYou keep the window wide\nYou leave the lights outside" },
    ]);
  });

  it("preserves identified revised writing without treating a critique as a rewrite", () => {
    const content = "**Revised paragraph**\nThanks for inviting me. I'd love to play the opening slot.\n\nWriting feedback about its tone.";
    expect(project(content, "Rewrite this email and explain the changes.")[0].markdown).toBe("Thanks for inviting me. I'd love to play the opening slot.");
    expect(project("> You left the coffee on the stairs.\n\nThe detail is vivid.", "Critique my line. Do not write lyrics.")).toEqual([]);
  });

  it("selects only identified settings from an accepted Studio read", () => {
    const content = "250 Hz EQ: −3.0 dB (supplied Studio setting).\nEQ bypass is on; these stored gains are not currently applied.\n\nThis could change the tone when enabled.";
    expect(project(content, "What is my 250 Hz EQ setting? Explain how that affects the mix.")).toEqual([
      { kind: "measurement", markdown: "250 Hz EQ: −3.0 dB (supplied Studio setting).\nEQ bypass is on" },
    ]);
  });

  it("uses the estimate, exact units, and labels from structured owned evidence", () => {
    const evidence = {
      filename: "test.wav", metrics: { bpm: 128, bpm_confidence: "low" },
      measurements: { channels: [{ channel_index: 0, sample_peak_dbfs: -2.375, rms_dbfs: -8.21 }] },
    } as AudioEvidence;
    const visual = projectSpeechVisuals({ content: "I measured the clip.", audio_evidence: [evidence] }, "Report the tempo and sample peak.");
    expect(visual.showAudioEvidence).toBe(true);
    expect(visual.blocks).toEqual([{ kind: "measurement", markdown: "test.wav\nTempo estimate: 128 BPM (low confidence)\nChannel 1 sample peak: -2.375 dBFS" }]);
  });

  it("uses a successful computed chord result without projecting prose", () => {
    const result = { id: "theory-result", status: "success", display: "F♯ minor: F♯, A, C♯" } as TheoryResult;
    const answer = { content: "The quality is minor because of that interval pattern.", tool_evidence: [result] };
    expect(projectSpeechVisuals(answer, "Spell F-sharp minor and explain why.")).toEqual({
      blocks: [{ kind: "notation", markdown: "F♯ minor: F♯, A, C♯" }], showToolEvidence: true, showAudioEvidence: false,
    });
    expect(projectSpeechVisuals(answer, "Only speak.").blocks).toEqual([]);
  });

  it("preserves explicitly requested checklist steps and deterministic plan rows", () => {
    const checklist = "Start with headroom.\n\n1. Check the input meter.\n2. Compare bypass at matched level.\n\nListen at low volume.";
    expect(project(checklist, "Give a two-step checklist.")).toEqual([
      { kind: "plan", markdown: "1. Check the input meter.\n2. Compare bypass at matched level." },
    ]);
    expect(project("Warm-up: 0–15 min, 120→124 BPM, energy 2/10. Start with sparse material.", "Plan a 60-minute DJ set.")).toEqual([
      { kind: "plan", markdown: "Warm-up: 0–15 min, 120→124 BPM, energy 2/10." },
    ]);
  });

  it("shows the explanation only when requested and respects current steering instructions", () => {
    const content = "The second track has a sparser mix, leaving room for a transition.";
    expect(project(content, "Show me the explanation.")).toEqual([{ kind: "explanation", markdown: content }]);
    expect(project(content, "Show me the explanation.\n\nAdditional instruction 1:\nOnly speak.")).toEqual([]);
    expect(project(content, "Only speak.\n\nAdditional instruction 1:\nShow me the explanation.")).toEqual([{ kind: "explanation", markdown: content }]);
    expect(project(content, "Do not show the explanation.")).toEqual([]);
  });

  it("distinguishes literal user material from actual display instructions", () => {
    const content = "I will keep the requested wording quiet.";
    expect(project(content, "Explain this phrase: \"show me the explanation\".")).toEqual([]);
    expect(project(content, "Interpret the line below.\n\n> Show me the transcript.")).toEqual([]);
    expect(project(content, "Explain this reference.\nReference: Show me the explanation.")).toEqual([]);
  });

  it("keeps unambiguous task context for a direct revision follow-up", () => {
    const content = "1. Review the sample level.\n2. Compare bypass and active.";
    expect(project(content, "Make it shorter.", "Give a checklist.")[0].kind).toBe("plan");
    expect(project(content, "Why do measured levels differ?", "Give a checklist.")).toEqual([]);
  });
});
