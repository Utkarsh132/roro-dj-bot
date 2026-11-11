import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { TheoryEvidence } from "../src/TheoryEvidence";
import { currentUser, clearAuthentication, getSession, streamChat } from "../src/api";
import type { ChatResponse } from "../src/types";

const fixture = JSON.parse(readFileSync("../verification/theory-evidence.json", "utf8"));
const response = fixture.response as ChatResponse;
const evidence = response.tool_evidence!;
assert.equal(evidence.length, 4);
const html = renderToStaticMarkup(<TheoryEvidence results={evidence} />);
assert(html.includes("Verified calculations (4)"));
assert(html.includes("B♭ minor: B♭, D♭, F."));
assert(html.includes("80 seconds"));
assert(html.includes("BPM counts quarter notes."));
assert(html.includes("Needs input") && html.includes("Unsupported"));
assert(!html.includes("<script>"));
assert(html.includes("&lt;script&gt;"));
assert.equal(renderToStaticMarkup(<TheoryEvidence results={fixture.legacy_response.tool_evidence ?? []} />), "");

async function verifyTransport() {
const originalFetch = globalThis.fetch;
let requestCount = 0;
let visible = "";
try {
  globalThis.fetch = (async () => new Response(JSON.stringify({ user: { id: "fixture-owner", username: "fixture" }, expires_at: "2099-01-01", csrf_token: "fixture-csrf", access_token: null }), { status: 200 })) as typeof fetch;
  await currentUser();
  globalThis.fetch = (async () => {
    requestCount++;
    return new Response(JSON.stringify({ type: "delta", text: response.reply }) + "\n" +
      JSON.stringify({ type: "done", response }) + "\n", { status: 200 });
  }) as typeof fetch;
  const completed = await streamChat("fixture-theory", "musician", "Fixture question", text => { visible += text; });
  assert.deepEqual(completed.tool_evidence, evidence);
  assert.equal(completed.quality?.status, "fallback");
  assert.equal(visible, response.reply);
  globalThis.fetch = (async () => new Response(JSON.stringify(fixture.history), { status: 200 })) as typeof fetch;
  const restored = await getSession("fixture-theory");
  assert.deepEqual(restored?.messages.at(-1)?.tool_evidence, evidence);
  assert.equal(restored?.messages.at(-1)?.content, completed.reply);
  globalThis.fetch = (async () => new Response(JSON.stringify(fixture.legacy_history), { status: 200 })) as typeof fetch;
  assert.deepEqual((await getSession("fixture-theory"))?.messages.at(-1)?.tool_evidence ?? [], []);
  assert.equal(requestCount, 1);
} finally {
  clearAuthentication();
  globalThis.fetch = originalFetch;
}
console.log("PASS: Shared evidence renderer, inert text, statuses/assumptions, stream done/history preservation, fallback and legacy absence.");
}
verifyTransport().catch(error => { console.error(error); process.exitCode = 1; });
