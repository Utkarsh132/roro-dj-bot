import { afterEach, describe, expect, it, vi } from "vitest";
import { latestSavedSpeechTurn } from "./speechConversation";
import { clearSpeechPreferences, readConversationMode, writeConversationMode } from "./useSpokenAnswers";
import type { Message } from "./types";

const user = (id: string, content: string): Message => ({ id, author: "user", content });
const assistant = (id: string, content: string): Message => ({ id, author: "assistant", content });

afterEach(() => vi.unstubAllGlobals());

describe("speech conversation presentation", () => {
  it("binds restored results to their own question while a new answer streams", () => {
    const answer = assistant("restored-1", "The current Studio Q is 0.71.");
    expect(latestSavedSpeechTurn([
      user("restored-0", "Show the Studio Q."), answer,
      user("next", "Show the full lyrics."), assistant("draft", "Draft lyrics will appear here."),
    ])).toEqual({ answer, request: "Show the Studio Q.", previousRequest: undefined });
  });

  it("admits a saved revision with its final instructions and ignores provisional text", () => {
    expect(latestSavedSpeechTurn([assistant("welcome", "Intro"), user("1", "Only speak."), assistant("draft", "Draft")])).toBeUndefined();
    const accepted: Message = {
      ...assistant("draft", "Accepted result"),
      speech_reference: { session_id: "owned", client_turn_id: "accepted-turn" },
    };
    expect(latestSavedSpeechTurn([user("1", "Only speak.\n\nAdditional instruction 1:\nShow the explanation."), accepted])?.request)
      .toContain("Show the explanation.");
  });

  it("retains mode for an owner across a remount and removes it on sign-out", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key),
      get length() { return store.size; },
      key: (index: number) => [...store.keys()][index] ?? null,
    });
    writeConversationMode("owner-a", "speech");
    expect(readConversationMode("owner-a")).toBe("speech");
    expect(readConversationMode("owner-b")).toBe("text");
    clearSpeechPreferences();
    expect(readConversationMode("owner-a")).toBe("text");
    expect(store.size).toBe(0);
  });
});
