import type { Message } from "./types";

export function isSavedSpeechAnswer(message: Message) {
  return message.author === "assistant" &&
    (Boolean(message.speech_reference) || message.id.startsWith("restored-"));
}

/** Use the accepted answer's own request, never a later in-flight question. */
export function latestSavedSpeechTurn(messages: Message[]) {
  let request = "";
  let previousRequest: string | undefined;
  let latest: { answer: Message; request: string; previousRequest?: string } | undefined;
  for (const message of messages) {
    if (message.author === "user") {
      previousRequest = request || undefined;
      request = message.content;
    } else if (isSavedSpeechAnswer(message)) {
      latest = { answer: message, request, previousRequest };
    }
  }
  return latest;
}
