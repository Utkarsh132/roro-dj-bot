/** Notify mounted private clients only after website sign-out is confirmed. */
export function notifyWebsiteSignOut(): void {
  window.dispatchEvent(new Event('roro:authentication-changed'))
  if (typeof BroadcastChannel === 'undefined') return
  const channel = new BroadcastChannel('roro-auth-state')
  channel.postMessage({ type: 'signed-out' })
  channel.close()
}
