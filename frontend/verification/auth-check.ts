import { strict as assert } from "node:assert";
import { webcrypto } from "node:crypto";
import {
  AUTH_EXPIRED_EVENT, AuthenticationError, abortPrivateRequests, analyzeAudio, clearAuthentication,
  currentUser, deleteSession, getSession, listSessions, login, logout, sendChat, streamChat,
} from "../src/api";
import { conversationHintURL, requestedConversationHint, setConversationHint } from "../src/conversationHint";

// Synthetic credentials and responses only; no real account material is read.
const auth = { user: { id: "fixture-owner-a", username: "fixture-a" }, expires_at: "2099-01-01T00:00:00Z", csrf_token: "fixture-csrf", access_token: null };
const accepted = { session_id: "fixture-session", role: "musician", reply: "E♭ minor: E♭, G♭, B♭.", profile: { role: "musician", genres: [], goals: [], preferences: {} }, suggested_actions: [], provider: "fixture", sources: [{ title: "Underlying page", marker: "[1]", url: "https://example.org/page", published_at: "2026-05-05" }], tool_evidence: [{ id: "fixture-calc", operation: "duration", display: "10 seconds", status: "success", output: { seconds: 10 } }], quality: { status: "accepted", retry_count: 0, buffered: true } };
const originalFetch = globalThis.fetch;
const originalWindow = (globalThis as any).window;
const originalCrypto = globalThis.crypto;
(globalThis as any).window = new EventTarget();
if (!globalThis.crypto) Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
let expiryEvents = 0;
(globalThis as any).window.addEventListener(AUTH_EXPIRED_EVENT, () => { expiryEvents++; });
type Call = { url: string; options: RequestInit };
let calls: Call[] = [];
function mock(body: unknown, status = 200) {
  globalThis.fetch = (async (url: RequestInfo | URL, options: RequestInit = {}) => {
    calls.push({ url: String(url), options });
    return new Response(status === 204 ? null : JSON.stringify(body), { status });
  }) as typeof fetch;
}
async function authenticate() { mock(auth); assert.deepEqual((await currentUser())?.user, auth.user); calls = []; }
function lastCall() { return calls.at(-1)!; }
function assertPrivate(method = "GET") {
  assert.equal(lastCall().options.credentials, "include");
  if (method !== "GET") assert.equal(new Headers(lastCall().options.headers).get("X-CSRF-Token"), auth.csrf_token);
}
async function verify() {
  try {
    const baseURL = "http://localhost:5173/music?preview_session=old-session&theme=dark#sources";
    const selectedURL = conversationHintURL(baseURL, "owned-session");
    assert.equal(requestedConversationHint(selectedURL), "owned-session");
    assert.equal(new URL(selectedURL).pathname, "/music");
    assert.equal(new URL(selectedURL).searchParams.get("theme"), "dark");
    assert.equal(new URL(selectedURL).hash, "#sources");
    assert.equal(requestedConversationHint(conversationHintURL(selectedURL, null)), null);
    assert.equal(requestedConversationHint("http://localhost:5173/?preview_session=../private"), null);
    assert.equal(requestedConversationHint("http://localhost:5173/?preview_session=" + "a".repeat(101)), null);
    assert.equal(requestedConversationHint(conversationHintURL(selectedURL, "invalid/id")), null);
    assert.equal(new URL(conversationHintURL("http://localhost:5173/?preview_session=old&preview_session=older", "owned-session")).searchParams.getAll("preview_session").length, 1);
    let browserHref = baseURL; let replacements = 0;
    Object.assign((globalThis as any).window, {
      location: { get href() { return browserHref; } },
      history: { replaceState(state: unknown, _title: string, href: string) { assert.equal(state, null); browserHref = href; replacements++; } },
    });
    setConversationHint("owned-session");
    assert.equal(requestedConversationHint(browserHref), "owned-session");
    setConversationHint(null);
    assert.equal(requestedConversationHint(browserHref), null);
    assert.equal(replacements, 2);
    clearAuthentication();
    await assert.rejects(sendChat("fixture-session", "musician", "fixture", undefined, null, "fixture-turn"), AuthenticationError);
    assert.equal(calls.length, 0, "signed-out private requests never fall back to anonymous fetch");
    mock(auth);
    assert.deepEqual((await login("fixture-a", "fixture-password")).user, auth.user);
    assert.equal(lastCall().options.credentials, "include");
    assert.deepEqual(JSON.parse(String(lastCall().options.body)), { username: "fixture-a", password: "fixture-password", client: "web" });
    mock({ detail: "Invalid credentials" }, 401);
    await assert.rejects(login("fixture-a", "fixture-wrong"), /Invalid credentials/);
    assert.equal(expiryEvents, 0, "bad credentials stay in the sign-in form");
    await authenticate();
    mock({ sessions: [{ id: "fixture-session", role: "musician", message_count: 2 }] });
    assert.equal((await listSessions()).length, 1); assertPrivate(); assert(lastCall().url.endsWith("/sessions?limit=20&offset=0"));
    mock({ profile: accepted.profile, messages: [{ role: "assistant", content: accepted.reply, sources: accepted.sources, tool_evidence: accepted.tool_evidence }] });
    const restored = await getSession("fixture-session"); assertPrivate();
    assert.deepEqual(restored?.messages[0].sources, accepted.sources); assert.deepEqual(restored?.messages[0].tool_evidence, accepted.tool_evidence);
    mock({ detail: "Conversation unavailable", code: "session_not_found" }, 404);
    assert.equal(await getSession("fixture-other-owner"), null); assertPrivate();
    mock(accepted); assert.deepEqual((await sendChat("fixture-session", "musician", "fixture", undefined, null, "fixture-turn")).sources, accepted.sources); assertPrivate("POST");
    assert.equal(JSON.parse(String(lastCall().options.body)).client_turn_id, "fixture-turn");
    mock({ filename: "fixture.wav", metrics: {} }); await analyzeAudio(new Blob(["fixture"]) as File); assertPrivate("POST");
    assert(lastCall().options.body instanceof FormData); assert.equal(new Headers(lastCall().options.headers).has("Content-Type"), false, "the browser supplies multipart boundaries");
    mock(null, 204); await deleteSession("fixture-session"); assertPrivate("DELETE");
    mock({ detail: "CSRF check failed", code: "csrf_failed" }, 403);
    await assert.rejects(sendChat("fixture-session", "musician", "fixture", undefined, null, "fixture-turn"), /CSRF check failed/);
    assert.equal(expiryEvents, 0);

    let visible = ""; const progress: string[] = [];
    globalThis.fetch = (async (url: RequestInfo | URL, options: RequestInit = {}) => {
      calls.push({ url: String(url), options });
      const lines = [{ type: "status", stage: "validating" }, { type: "delta", text: accepted.reply }, { type: "done", response: accepted }].map(event => JSON.stringify(event)).join("\n") + "\n";
      const bytes = new TextEncoder().encode(lines);
      return new Response(new ReadableStream({ start(controller) { controller.enqueue(bytes.slice(0, 19)); controller.enqueue(bytes.slice(19)); controller.close(); } }));
    }) as typeof fetch;
    const streamed = await streamChat("fixture-session", "musician", "fixture", text => { visible += text; }, undefined, null, stage => progress.push(stage), "fixture-turn");
    assert.equal(visible, accepted.reply); assert.deepEqual(progress, ["validating"]); assert.deepEqual(streamed, accepted); assertPrivate("POST");
    mock({ detail: "Authentication required", code: "auth_required" }, 401);
    await assert.rejects(getSession("fixture-session"), AuthenticationError); assert.equal(expiryEvents, 1);
    const countAfterExpiry = calls.length;
    await assert.rejects(listSessions(), AuthenticationError); assert.equal(calls.length, countAfterExpiry);

    for (const code of ["auth_expired", "auth_required", "auth_error"]) {
      await authenticate(); visible = "";
      globalThis.fetch = (async () => new Response(JSON.stringify({ type: "error", code, message: "Sign in again to continue" }) + "\n")) as typeof fetch;
      await assert.rejects(streamChat("fixture-session", "musician", "fixture", text => { visible += text; }), AuthenticationError);
      assert.equal(visible, "", "auth failure never displays a candidate or returns done");
    }
    await authenticate();
    let wasAborted = false;
    globalThis.fetch = (async (_url: RequestInfo | URL, options: RequestInit = {}) => new Response(new ReadableStream({
      start(controller) { options.signal?.addEventListener("abort", () => { wasAborted = true; controller.error(new DOMException("cancelled", "AbortError")); }); },
    }))) as typeof fetch;
    const controller = new AbortController();
    const cancellation = assert.rejects(streamChat("fixture-session", "musician", "fixture", () => {}, controller.signal), error => (error as Error).name === "AbortError");
    await Promise.resolve(); controller.abort(); await cancellation; assert(wasAborted);

    await authenticate();
    let resolveStale: (response: Response) => void = () => {};
    let staleSignal: AbortSignal | undefined;
    globalThis.fetch = ((_url: RequestInfo | URL, options: RequestInit = {}) => { staleSignal = options.signal ?? undefined; return new Promise(resolve => { resolveStale = resolve; }); }) as typeof fetch;
    const stale = assert.rejects(sendChat("fixture-session", "musician", "fixture", undefined, null, "fixture-turn"), error => (error as Error).name === "AbortError");
    abortPrivateRequests(); assert(staleSignal?.aborted); resolveStale(new Response(JSON.stringify(accepted))); await stale;

    // A late authentication failure from an old account cannot invalidate the
    // newly signed-in account, even if the old response body arrives late.
    await authenticate();
    let resolveOldError: (body: unknown) => void = () => {};
    const oldResponse = new Response(null, { status: 401 });
    oldResponse.json = () => new Promise(resolve => { resolveOldError = resolve; });
    globalThis.fetch = (async () => oldResponse) as typeof fetch;
    const oldFailure = assert.rejects(getSession("fixture-session"), error => (error as Error).name === "AbortError");
    await Promise.resolve(); await Promise.resolve();
    const eventsBeforeAccountChange = expiryEvents;
    const secondAuth = { ...auth, user: { id: "fixture-owner-b", username: "fixture-b" }, csrf_token: "fixture-csrf-b" };
    mock(secondAuth); await login("fixture-b", "fixture-password-b");
    resolveOldError({ code: "auth_required", detail: "Authentication required" }); await oldFailure;
    assert.equal(expiryEvents, eventsBeforeAccountChange);
    mock(accepted); await sendChat("fixture-session-b", "musician", "fixture", undefined, null, "fixture-turn-b");
    assert.equal(new Headers(lastCall().options.headers).get("X-CSRF-Token"), secondAuth.csrf_token);

    await authenticate();
    let generationAborted = false;
    globalThis.fetch = (async (url: RequestInfo | URL, options: RequestInit = {}) => {
      calls.push({ url: String(url), options });
      if (String(url).endsWith("/auth/logout")) return new Response(null, { status: 204 });
      return new Response(new ReadableStream({ start(controller) { options.signal?.addEventListener("abort", () => { generationAborted = true; controller.error(new DOMException("cancelled", "AbortError")); }); } }));
    }) as typeof fetch;
    const interrupted = assert.rejects(streamChat("fixture-session", "musician", "fixture", () => {}), error => (error as Error).name === "AbortError");
    await Promise.resolve(); await logout(); await interrupted; assert(generationAborted); assertPrivate("POST");
    assert(lastCall().url.endsWith("/auth/logout"));
    await assert.rejects(getSession("fixture-session"), AuthenticationError);
    mock({ code: "auth_required" }, 401); assert.equal(await currentUser(), null);
    console.log("PASS: URL conversation hint replacement/clearing, cookie/CSRF requests, sign-in errors, owned restoration, accepted sources/calculations, streaming progress, HTTP/NDJSON expiry, cancellation, stale-result rejection and logout revocation.");
  } finally {
    clearAuthentication(); globalThis.fetch = originalFetch; (globalThis as any).window = originalWindow;
    if (!originalCrypto) delete (globalThis as any).crypto;
  }
}
verify().catch(error => { console.error(error); process.exitCode = 1; });
