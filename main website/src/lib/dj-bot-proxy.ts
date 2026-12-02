import { createDjAssertion, type WebsiteIdentity } from './dj-bot-trust'
import { isAppError } from './errors'
import { resolveDjRequestOrigin, type DjConnection } from './dj-bot-connection'
import { readBoundedBody } from './request-body'
import { CopilotAccessError } from './dj-copilot-access'
import { ContentGaps, NdjsonContentObservation } from '../components/lyrics/copilot/streamObservations'

// Website authentication is authoritative. No DJ cookies, bearer credentials,
// password copies or email/handle account matching cross this local bridge.
const sessionId = '[A-Za-z0-9_-]{3,100}'
const uuid = '[a-fA-F0-9-]{36}'
const safeRequestId = /^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i
const routes: [RegExp, string[]][] = [
  [/^(health|ready|api\/v1\/capabilities)$/, ['GET']],
  [/^api\/v1\/auth\/me$/, ['GET']],
  [/^api\/v1\/components$/, ['GET']],
  [/^api\/v1\/sessions$/, ['GET']],
  [new RegExp(`^api/v1/sessions/${sessionId}$`), ['GET', 'DELETE']],
  [/^api\/v1\/chat(\/stream)?$/, ['POST']],
  [/^api\/v1\/chat\/turns\/[0-9a-fA-F-]{36}\/(instructions|cancel)$/, ['POST']],
  [/^api\/v1\/audio\/analyze$/, ['POST']],
  [/^api\/v1\/speech\/status$/, ['GET']],
  [/^api\/v1\/speech\/messages$/, ['GET']],
  [/^api\/v1\/speech\/jobs$/, ['POST']],
  [new RegExp(`^api/v1/speech/jobs/${uuid}$`), ['GET', 'DELETE']],
  [new RegExp(`^api/v1/speech/jobs/${uuid}/chunks/[0-9]{1,5}$`), ['GET']],
  [new RegExp(`^api/v1/speech/requests/${uuid}$`), ['DELETE']],
  [/^api\/v1\/voice\/status$/, ['GET']],
  [/^api\/v1\/voice\/transcribe$/, ['POST']],
  [new RegExp(`^api/v1/audio/analyses/${uuid}$`), ['GET', 'DELETE']],
]

export type DJWebsiteAccess = {
  authenticate: () => Promise<WebsiteIdentity | null>
  assertCsrf: (request: Request) => Promise<void>
  isActive: (identity: WebsiteIdentity) => Promise<boolean>
  assertCopilot?: (identity: WebsiteIdentity) => Promise<void>
  secret: () => string
  connection?: DjConnection
}

function error(status: number, detail: string, code?: string) {
  return Response.json({ detail, ...(code ? { code } : {}) }, { status, headers: {
    'Cache-Control': 'no-store', ...(code === 'auth_unavailable' ? { 'Retry-After': '2' } : {}),
  } })
}

export async function relayDjRequest(request: Request, path: string[], fetcher: typeof fetch = fetch,
  access?: DJWebsiteAccess) {
  const started = performance.now()
  const timings: Record<string, number> = {}
  const duration = (name: string, since: number) => {
    timings[name] = Math.max(0, performance.now() - since)
  }
  const incoming = new URL(request.url)
  const connection = access?.connection ?? { websiteOrigins: [], upstreamOrigin: 'http://127.0.0.1:8000' }
  const upstreamOrigin = connection.upstreamOrigin
  const requestOrigin = resolveDjRequestOrigin(request, connection)
  if (!requestOrigin) {
    return error(403, 'The DJ bot connection is not enabled for this origin.')
  }
  const origin = request.headers.get('origin')
  const mutation = !['GET', 'HEAD'].includes(request.method)
  if ((mutation && !origin) || (origin && origin !== requestOrigin)
    || request.headers.get('sec-fetch-site') === 'cross-site') {
    return error(403, 'Request origin is not allowed')
  }
  const endpoint = path.join('/')
  if (/^api\/v1\/auth\/(login|logout)$/.test(endpoint)) {
    return error(409, 'Use the website sign-in and sign-out controls for DJ Copilot.')
  }
  const match = routes.find(([pattern]) => pattern.test(endpoint))
  if (!match) return error(404, 'DJ bot endpoint not found')
  if (!match[1].includes(request.method)) return error(405, 'Method not allowed')
  if (request.headers.has('authorization')) return error(403, 'Use the website sign-in controls.')

  const publicEndpoint = /^(health|ready|api\/v1\/capabilities)$/.test(endpoint)
  let identity: WebsiteIdentity | null = null
  let key: string | undefined
  const authStarted = performance.now()
  if (!publicEndpoint) {
    if (!access) return error(401, 'Sign in to the website to use DJ Copilot.', 'auth_required')
    try {
      identity = await access.authenticate()
      if (!identity) return error(401, 'Sign in to the website to use DJ Copilot.', 'auth_required')
      await access.assertCopilot?.(identity)
      if (mutation) await access.assertCsrf(request)
      key = access.secret()
    } catch (reason) {
      if (reason instanceof CopilotAccessError) return error(reason.status, reason.message, reason.code)
      if (isAppError(reason)) return error(reason.status, reason.message)
      return error(503, 'Website access could not be verified. Please try again.', 'auth_unavailable')
    }
  }

  duration('proxy_auth', authStarted)
  const target = new URL(`/${endpoint}`, upstreamOrigin)
  // Only pagination is accepted. Sign the complete resulting path and query.
  if (endpoint === 'api/v1/sessions') {
    for (const name of ['limit', 'offset']) {
      const value = incoming.searchParams.get(name)
      if (value !== null && /^\d{1,8}$/.test(value)) target.searchParams.set(name, value)
    }
  }
  if (endpoint === 'api/v1/speech/messages') {
    const value = incoming.searchParams.get('session_id')
    if (!value || !new RegExp(`^${sessionId}$`).test(value)) return error(422, 'Choose an owned conversation.')
    target.searchParams.set('session_id', value)
  }
  const voiceUpload = endpoint === 'api/v1/voice/transcribe'
  const audioUpload = endpoint === 'api/v1/audio/analyze'
  const maximum = voiceUpload ? 4 * 1024 * 1024 + 64 * 1024 : audioUpload ? 11 * 1024 * 1024 : 64 * 1024
  const length = Number(request.headers.get('content-length') || 0)
  if (length > maximum) return error(413, audioUpload
    ? 'Choose an audio file of 10 MiB or less.' : voiceUpload ? 'Choose a voice recording of 4 MiB or less.' : 'Request is too large.')
  let body: Uint8Array
  const bodyStarted = performance.now()
  try { body = mutation ? await readBoundedBody(request, { maxBytes: maximum,
    deadlineMs: audioUpload ? 180_000 : voiceUpload ? 30_000 : 15_000, idleTimeoutMs: 30_000 }) : new Uint8Array() }
  catch (reason) {
    if (request.signal.aborted) return error(499, 'Request cancelled.')
    const tooLarge = isAppError(reason) && reason.status === 413
    return error(tooLarge ? 413 : isAppError(reason) && reason.status === 400 ? 400 : 408,
      tooLarge ? 'Request is too large.' : 'Upload timed out. Please try again.')
  }
  duration('proxy_body', bodyStarted)
  const headers = new Headers({ Origin: upstreamOrigin })
  for (const name of ['content-type', 'accept']) {
    const value = request.headers.get(name)
    if (value) headers.set(name, value)
  }
  const authorizationStarted = performance.now()
  if (identity && access) {
    try {
      if (!(await access.isActive(identity))) return error(401, 'Your website session ended. Sign in again.', 'auth_expired')
      await access.assertCopilot?.(identity)
      for (const [name, value] of Object.entries(createDjAssertion(identity, request.method,
        target.pathname + target.search, body, key))) headers.set(name, value)
    } catch (reason) {
      if (reason instanceof CopilotAccessError) return error(reason.status, reason.message, reason.code)
      return error(503, 'Website access could not be verified. Please try again.', 'auth_unavailable')
    }
  }

  duration('proxy_authorization', authorizationStarted)
  const abort = new AbortController()
  let interval: ReturnType<typeof setInterval> | undefined
  let revoked = false
  let authUnavailable = false
  let copilotUnavailable: CopilotAccessError | undefined
  let checking = false
  let stopped = false
  const stop = () => {
    if (stopped) return
    stopped = true
    if (interval) clearInterval(interval)
  }
  // Fresh reads bypass React's request cache. Backend acceptance also rechecks
  // the website session immediately before it saves a conversation turn.
  if (identity && access) {
    interval = setInterval(async () => {
      if (checking || stopped) return
      checking = true
      try {
        if (!(await access.isActive(identity!))) { revoked = true; abort.abort() }
        else await access.assertCopilot?.(identity!)
      } catch (reason) {
        if (reason instanceof CopilotAccessError) copilotUnavailable = reason
        else authUnavailable = true
        abort.abort()
      }
      finally { checking = false }
    }, 1000)
    interval.unref?.()
  }
  try {
    const upstreamStarted = performance.now()
    const upstream = await fetcher(target, {
      method: request.method, headers,
      body: mutation && body.byteLength ? Buffer.from(body) : undefined,
      cache: 'no-store', redirect: 'error',
      signal: AbortSignal.any([request.signal, abort.signal,
        AbortSignal.timeout(voiceUpload ? 50_000 : endpoint.startsWith('api/v1/chat') || audioUpload ? 150_000 : 10_000)]),
    })
    duration('upstream_headers', upstreamStarted)
    duration('proxy_headers_total', started)
    const responseHeaders = new Headers({
      'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no',
      // Fixed names and numeric monotonic durations only. These overlapping
      // spans describe time to headers, not time to a useful answer.
      'Server-Timing': Object.entries(timings).map(([name, ms]) => `${name};dur=${ms.toFixed(3)}`).join(', '),
    })
    const incomingRequestId = upstream.headers.get('x-roro-request-id')
    const requestId = incomingRequestId && safeRequestId.test(incomingRequestId) ? incomingRequestId : undefined
    if (requestId) {
      responseHeaders.set('X-Roro-Request-ID', requestId)
    }
    for (const name of ['content-type', 'retry-after']) {
      const value = upstream.headers.get(name)
      if (value) responseHeaders.set(name, value)
    }
    // Byte chunks can contain progress or partial/multiple NDJSON frames. Keep
    // transport and bounded parsed-content observations separate. Text is used
    // ephemerally to identify delta lengths and is never retained in the log.
    // No read-ahead, additional waits or forwarding threshold is introduced.
    const streamStarted = performance.now()
    const streaming = endpoint === 'api/v1/chat/stream' && upstream.ok
    const readGaps = new ContentGaps()
    const forwardGaps = new ContentGaps()
    const upstreamContent = streaming ? new NdjsonContentObservation() : undefined
    const forwardedContent = streaming ? new NdjsonContentObservation() : undefined
    let firstUpstreamChunkMs: number | null = null
    let firstForwardMs: number | null = null
    let lastUpstreamChunkMs: number | null = null
    let lastForwardMs: number | null = null
    let maxReadToForwardMs = 0
    let upstreamChunks = 0
    let upstreamBytes = 0
    let forwardedChunks = 0
    let forwardedBytes = 0
    let streamLogged = false
    const elapsed = () => Math.max(0, performance.now() - streamStarted)
    const bounded = (value: number) => Number.isFinite(value) ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, value)) : 0
    const milliseconds = (value: number | null) => value === null ? null : Number(bounded(value).toFixed(3))
    const observe = (kind: 'read' | 'forward', bytes: Uint8Array, at: number) => {
      try {
        if (kind === 'read') { readGaps.observe(bytes.byteLength, at); upstreamContent?.receive(bytes, at) }
        else { forwardGaps.observe(bytes.byteLength, at); forwardedContent?.receive(bytes, at) }
      } catch { /* Optional observation cannot interrupt forwarding. */ }
    }
    const logStream = (outcome: 'closed' | 'cancelled' | 'error') => {
      if (streamLogged || endpoint !== 'api/v1/chat/stream') return
      streamLogged = true
      try {
        upstreamContent?.finish(); forwardedContent?.finish()
        console.info(JSON.stringify({
          event: 'dj.proxy_stream_timing', name: 'chat_stream', outcome,
          ...(requestId ? { request_id: requestId } : {}),
          upstream_status: upstream.status,
          first_upstream_chunk_ms: milliseconds(firstUpstreamChunkMs), first_forward_ms: milliseconds(firstForwardMs),
          last_upstream_chunk_ms: milliseconds(lastUpstreamChunkMs), last_forward_ms: milliseconds(lastForwardMs),
          max_read_to_forward_ms: milliseconds(maxReadToForwardMs), stream_total_ms: milliseconds(elapsed()),
          upstream_chunks: upstreamChunks, upstream_bytes: upstreamBytes,
          forwarded_chunks: forwardedChunks, forwarded_bytes: forwardedBytes,
          // Gap units here are bytes. Parsed delta lengths below are UTF-16
          // units. "Forward" means enqueued, not received/painted by a browser.
          upstream_read_gaps: readGaps.snapshot(), forward_enqueue_gaps: forwardGaps.snapshot(),
          ...(upstreamContent ? { upstream_content: upstreamContent.snapshot() } : {}),
          ...(forwardedContent ? { forwarded_content: forwardedContent.snapshot() } : {}),
        }))
      } catch { /* Diagnostic output must never interrupt private delivery. */ }
    }
    if (!upstream.body) { stop(); logStream('closed'); return new Response(null, { status: upstream.status, headers: responseHeaders }) }
    const reader = upstream.body.getReader()
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const chunk = await reader.read()
          const readAt = elapsed()
          if (!chunk.done) {
            firstUpstreamChunkMs ??= readAt
            lastUpstreamChunkMs = readAt
            upstreamChunks = bounded(upstreamChunks + 1)
            upstreamBytes = bounded(upstreamBytes + chunk.value.byteLength)
            observe('read', chunk.value, readAt)
          }
          if (revoked || authUnavailable || copilotUnavailable) throw new Error('website_access_changed')
          if (chunk.done) { stop(); controller.close(); reader.releaseLock(); logStream('closed') }
          else {
            controller.enqueue(chunk.value)
            const forwardedAt = elapsed()
            firstForwardMs ??= forwardedAt
            lastForwardMs = forwardedAt
            maxReadToForwardMs = Math.max(maxReadToForwardMs, forwardedAt - readAt)
            forwardedChunks = bounded(forwardedChunks + 1)
            forwardedBytes = bounded(forwardedBytes + chunk.value.byteLength)
            observe('forward', chunk.value, forwardedAt)
          }
        } catch {
          stop()
          if (streaming && (revoked || authUnavailable || copilotUnavailable)) {
            const frame = new TextEncoder().encode(JSON.stringify({
              type: authUnavailable || copilotUnavailable ? 'error' : 'auth_error',
              code: copilotUnavailable?.code ?? (authUnavailable ? 'auth_unavailable' : 'auth_expired'),
              message: copilotUnavailable?.message ?? (authUnavailable ? 'Website access could not be verified. Please retry; your draft is retained.'
                : 'Your website session ended. Sign in again.'
              ),
            }) + '\n')
            controller.enqueue(frame)
            const forwardedAt = elapsed()
            firstForwardMs ??= forwardedAt
            lastForwardMs = forwardedAt
            forwardedChunks = bounded(forwardedChunks + 1)
            forwardedBytes = bounded(forwardedBytes + frame.byteLength)
            observe('forward', frame, forwardedAt)
            controller.close()
          } else controller.error(new Error('DJ Copilot request was interrupted.'))
          logStream(request.signal.aborted ? 'cancelled' : 'error')
          await reader.cancel().catch(() => {})
        }
      },
      async cancel(reason) { stop(); abort.abort(); logStream('cancelled'); await reader.cancel(reason).catch(() => {}) },
    })
    // Set-Cookie is never relayed: website auth is the only browser login.
    return new Response(stream, { status: upstream.status, headers: responseHeaders })
  } catch {
    stop()
    if (copilotUnavailable) return error(copilotUnavailable.status, copilotUnavailable.message, copilotUnavailable.code)
    if (revoked) return error(401, 'Your website session ended. Sign in again.', 'auth_expired')
    if (authUnavailable) return error(503, 'Website access could not be verified. Please try again.', 'auth_unavailable')
    if (request.signal.aborted) return error(499, 'Request cancelled.')
    return error(503, 'Your DJ bot is offline. Start the local DJ bot and try again.')
  }
}
