// This URL value identifies a requested conversation, never an identity or
// credential. Restoration must still authenticate and perform an owner GET.
const PARAMETER = "preview_session";
const VALID_ID = /^[A-Za-z0-9_-]{3,100}$/;

export function requestedConversationHint(href: string): string | null {
  const requested = new URL(href).searchParams.get(PARAMETER);
  return requested && VALID_ID.test(requested) ? requested : null;
}

export function conversationHintURL(href: string, sessionId: string | null): string {
  const url = new URL(href);
  if (sessionId && VALID_ID.test(sessionId)) url.searchParams.set(PARAMETER, sessionId);
  else url.searchParams.delete(PARAMETER);
  return url.href;
}

export function setConversationHint(sessionId: string | null): void {
  const href = conversationHintURL(window.location.href, sessionId);
  // No localStorage, sessionStorage, token or account data is written. Replace
  // rather than push so this update does not add a stale reference to Back.
  window.history.replaceState(null, "", href);
  if (window.parent !== window) {
    window.parent.postMessage({ type: "rorodj:conversation-hint", sessionId }, window.location.origin);
  }
}
