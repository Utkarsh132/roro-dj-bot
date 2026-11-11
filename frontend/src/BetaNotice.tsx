/** A plain feedback link: no conversation, audio, URL query or diagnostics are attached. */
export function configuredWebsiteFeedbackHref(websiteUrl?: string): string | null {
  if (!websiteUrl?.trim()) return null;
  try {
    const url = new URL(websiteUrl);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.username || url.password || (url.protocol !== "https:" && !(local && url.protocol === "http:"))) return null;
    return new URL("/feedback", url.origin).href;
  } catch { return null; }
}

export function CopilotBetaNotice({ feedbackHref = "/feedback" }: { feedbackHref?: string | null }) {
  return <aside className="copilot-beta-notice" aria-label="Copilot beta notice" role="note">
    <p><strong>Copilot beta.</strong> Musical or factual guidance can be wrong. Availability and usage limits apply.</p>
    <p>{feedbackHref ? <a href={feedbackHref} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" aria-label="Send feedback (opens in a new tab)">Send feedback</a> : "Use the RORO website’s feedback form."} Only include details you want RORO to review.</p>
  </aside>;
}
