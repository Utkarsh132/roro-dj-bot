import { strict as assert } from "node:assert";
import { renderToStaticMarkup } from "react-dom/server";
import { CopilotBetaNotice, configuredWebsiteFeedbackHref } from "../src/BetaNotice";
import { PrivateDraftMemory } from "../src/steering";

const markup = renderToStaticMarkup(<CopilotBetaNotice />);
assert.match(markup, /Copilot beta/);
assert.match(markup, /Musical or factual guidance can be wrong/);
assert.match(markup, /Availability and usage limits apply/);
assert.match(markup, /href="\/feedback"/);
assert.match(markup, /target="_blank"/);
assert.match(markup, /rel="noopener noreferrer"/);
assert.match(markup, /referrerPolicy="no-referrer"|referrerpolicy="no-referrer"/);
assert.match(markup, /Only include details you want RORO to review/);
assert.doesNotMatch(markup, /<form|<input|<textarea|<script|\?[^<]*session|recording_id|conversation_id/);
assert.equal(configuredWebsiteFeedbackHref("https://beta.example.invalid/lyrics?preview_session=private#draft"), "https://beta.example.invalid/feedback");
assert.equal(configuredWebsiteFeedbackHref("http://localhost:3000/lyrics?private=1"), "http://localhost:3000/feedback");
for (const address of [undefined, "", "not a url", "javascript:alert(1)", "http://website.example.invalid", "https://user:secret@example.invalid"]) {
  assert.equal(configuredWebsiteFeedbackHref(address), null);
}
assert.doesNotMatch(renderToStaticMarkup(<CopilotBetaNotice feedbackHref={null} />), /href=/);

const memory = new PrivateDraftMemory<{ text: string; audio: object | null }>(3);
memory.useOwner("immutable-a"); const oldPanelEpoch = memory.epoch;
const privateFileReference = { synthetic: true };
memory.put("immutable-a", "conversation-a", { text: "Synthetic unsent draft", audio: privateFileReference }, oldPanelEpoch);
memory.useOwner("immutable-a");
assert.equal(memory.get("immutable-a", "conversation-a")?.text, "Synthetic unsent draft", "same-owner retry keeps the draft");
memory.clear();
assert.equal(memory.latest("immutable-a"), null, "logout clears retained text and audio references");
memory.put("immutable-a", "conversation-a", { text: "Stale panel cleanup", audio: privateFileReference }, oldPanelEpoch);
assert.equal(memory.latest("immutable-a"), null, "old unmount cannot repopulate cleared state");
memory.useOwner("immutable-b"); const ownerBEpoch = memory.epoch;
memory.put("immutable-b", "conversation-b", { text: "B draft", audio: null }, ownerBEpoch);
memory.useOwner("immutable-a");
assert.equal(memory.latest("immutable-b"), null, "a verified account switch clears prior owner state");
memory.put("immutable-b", "conversation-b", { text: "Late B cleanup", audio: null }, ownerBEpoch);
assert.equal(memory.latest("immutable-b"), null);
memory.put("immutable-a", "new-a", { text: "Fresh A draft", audio: null }, memory.epoch);
assert.equal(memory.get("immutable-a", "new-a")?.text, "Fresh A draft");
console.log("PASS: beta notice/limits, plain privacy-safe feedback link, explicit standalone destination, logout/account-boundary draft clearing and stale-unmount isolation.");
