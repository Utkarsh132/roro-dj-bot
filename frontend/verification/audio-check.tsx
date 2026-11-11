import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { AudioEvidenceCards } from "../src/AudioEvidence";
import { audioSelectionError } from "../src/audioSelection";
import { analyzeAudio, clearAuthentication, currentUser, getSession, sendChat, streamChat } from "../src/api";
import type { AudioAnalysis, AudioEvidence, ChatResponse } from "../src/types";
const fixture = JSON.parse(readFileSync("../verification/audio-evidence.json", "utf8"));
const response = fixture.response as ChatResponse;
const analysis = fixture.analysis as AudioAnalysis;
const evidence = response.audio_evidence as AudioEvidence[];
const html = renderToStaticMarkup(<AudioEvidenceCards evidence={evidence} />);
assert(html.includes("Measured audio evidence (1)"));
assert(html.includes("Left") && html.includes("Right"));
assert(html.includes("100.0% of measured spectrum"));
assert(html.includes("Coverage: partial, through 4000 Hz"));
assert(html.includes("Unavailable") && html.includes("Coverage: unavailable"));
assert(html.includes("Timestamped measurements (1)"));
assert(html.includes("0.00–1.00 seconds"));
assert(html.includes("not LUFS or true peaks"));
assert(html.includes("not ideal mix targets"));
assert(html.includes("&lt;script&gt;") && !html.includes("<script>"));
assert.equal(renderToStaticMarkup(<AudioEvidenceCards evidence={[]} />), "");
assert.equal(audioSelectionError({ name: "clip.wav", size: 10 * 1024 * 1024 }), null);
assert(audioSelectionError({ name: "clip.wav", size: 10 * 1024 * 1024 + 1 })?.includes("10 MiB"));
assert.equal(audioSelectionError({ name: "clip.m4a", size: 1 }), null);
assert.equal(audioSelectionError({ name: "clip.aac", size: 1 }), null);
assert(audioSelectionError({ name: "clip.mp4", size: 1 })?.includes("Convert video"));
assert(audioSelectionError({ name: "clip.wav", size: 0 })?.includes("nonempty"));
let calls: { url: string; options: RequestInit }[] = [];
const originalFetch = globalThis.fetch;
async function verify() {
  try {
    globalThis.fetch = (async () => new Response(JSON.stringify({ user: { id: "fixture-owner", username: "fixture" }, csrf_token: "fixture-csrf", expires_at: "2099-01-01", access_token: null }))) as typeof fetch;
    await currentUser();
    globalThis.fetch = (async (url: RequestInfo | URL, options: RequestInit = {}) => {
      calls.push({ url: String(url), options }); return new Response(JSON.stringify(response));
    }) as typeof fetch;
    await sendChat("fixture-audio", "producer", "Review my clip", undefined,
      { filename: "fixture.wav", metrics: { ...analysis.metrics, rms_dbfs: 12345 }, eq_db: {}, playing: false, position_seconds: 0 }, "fixture-turn", analysis.analysis_id);
    const sent = JSON.parse(String(calls.at(-1)?.options.body));
    assert.equal(sent.audio_analysis_id, analysis.analysis_id);
    assert.equal(sent.message, "Review my clip");
    assert.equal(sent.studio.metrics, null, "client numeric metrics cannot enter the evidence contract");
    assert(!String(calls.at(-1)?.options.body).includes("12345"));
    globalThis.fetch = (async (url: RequestInfo | URL, options: RequestInit = {}) => {
      calls.push({ url: String(url), options }); return new Response(JSON.stringify(fixture.history));
    }) as typeof fetch;
    assert.deepEqual((await getSession("fixture-audio"))?.messages[0].audio_evidence, evidence);
    globalThis.fetch = (async () => new Response(JSON.stringify(fixture.legacy_history))) as typeof fetch;
    assert.deepEqual((await getSession("fixture-audio"))?.messages[0].audio_evidence ?? [], []);
    let visible = ""; const stages: string[] = [];
    globalThis.fetch = (async (url: RequestInfo | URL, options: RequestInit = {}) => {
      calls.push({ url: String(url), options });
      return new Response([{ type: "status", stage: "validating" }, { type: "done", response }].map(value => JSON.stringify(value)).join("\n") + "\n");
    }) as typeof fetch;
    const accepted = await streamChat("fixture-audio", "producer", "Review my clip", delta => { visible += delta; }, undefined, null, stage => stages.push(stage), "fixture-turn", analysis.analysis_id);
    assert.deepEqual(accepted.audio_evidence, evidence); assert.equal(visible, ""); assert.deepEqual(stages, ["validating"]);
    assert.equal(JSON.parse(String(calls.at(-1)?.options.body)).audio_analysis_id, analysis.analysis_id);
    let aborted = false;
    globalThis.fetch = (async (_url: RequestInfo | URL, options: RequestInit = {}) => new Promise((_resolve, reject) => {
      options.signal?.addEventListener("abort", () => { aborted = true; reject(new DOMException("cancelled", "AbortError")); });
    })) as typeof fetch;
    const controller = new AbortController();
    const upload = assert.rejects(analyzeAudio(new File(["fixture"], "fixture.wav"), controller.signal), e => (e as Error).name === "AbortError");
    await Promise.resolve(); controller.abort(); await upload; assert(aborted);
    let resolveStale: (response: Response) => void = () => {};
    globalThis.fetch = ((_url: RequestInfo | URL, _options: RequestInit = {}) => new Promise(resolve => { resolveStale = resolve; })) as typeof fetch;
    const stale = assert.rejects(analyzeAudio(new File(["fixture"], "fixture.wav")), e => (e as Error).name === "AbortError");
    clearAuthentication(); resolveStale(new Response(JSON.stringify(analysis))); await stale;
    console.log("PASS: owned audio UUID dispatch, numeric metrics stripped, band coverage/units/segments/inert rendering, legacy history, accepted evidence restoration, upload Stop and stale account rejection.");
  } finally { globalThis.fetch = originalFetch; clearAuthentication(); }
}
verify().catch(error => { console.error(error); process.exitCode = 1; });
