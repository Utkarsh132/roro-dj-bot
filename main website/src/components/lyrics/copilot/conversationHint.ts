// This URL value identifies a requested conversation, never an identity or
// credential. Restoration must still authenticate and perform an owner GET.
const PARAMETER = "preview_session";
const VALID_ID = /^[A-Za-z0-9_-]{3,100}$/;

export function validConversationHint(value: unknown): value is string {
  return typeof value === "string" && VALID_ID.test(value);
}

export function requestedConversationHint(href: string): string | null {
  const requested = new URL(href).searchParams.get(PARAMETER);
  return validConversationHint(requested) ? requested : null;
}

export function conversationHintURL(href: string, sessionId: string | null): string {
  const url = new URL(href);
  if (validConversationHint(sessionId)) url.searchParams.set(PARAMETER, sessionId);
  else url.searchParams.delete(PARAMETER);
  return url.href;
}

export function setConversationHint(sessionId: string | null): void {
  const href = conversationHintURL(window.location.href, sessionId);
  // No localStorage, sessionStorage, token or account data is written. Replace
  // rather than push so this update does not add a stale reference to Back.
  // Preserve Next's navigation metadata and every other page query parameter.
  window.history.replaceState(window.history.state, "", href);
}
