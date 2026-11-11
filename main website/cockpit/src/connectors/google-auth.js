// Exchanges a long-lived refresh token for a short-lived access token.
// Google refresh tokens don't expire for normal use, so this is all the auth
// the cockpit needs — no OAuth server, no callback URL, no library.

const cache = new Map(); // clientId -> { token, expiresAt }

export async function accessToken({ clientId, clientSecret, refreshToken }) {
  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error('missing OAuth credentials — see README section "Connecting Google"');
  }

  const hit = cache.get(clientId);
  if (hit && hit.expiresAt > Date.now() + 60_000) return hit.token;

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token'
    })
  });

  const body = await res.json();
  if (!res.ok) {
    throw new Error(`OAuth failed (${res.status}): ${body.error_description || body.error || 'unknown'}`);
  }

  cache.set(clientId, {
    token: body.access_token,
    expiresAt: Date.now() + (body.expires_in || 3600) * 1000
  });
  return body.access_token;
}

export function daysAgo(n) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}
