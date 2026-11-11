// Disposable external observer/generator: no application imports or secrets.
// Runs on the exact labelled internal fixture network with no published port.
const config = JSON.parse(process.argv[2] || '{}')
if (config.mode === 'ready') {
  let ready = false
  try {
    const response = await fetch('http://app:3000/api/health', { signal: AbortSignal.timeout(3000), redirect: 'manual' })
    const reader = response.body.getReader()
    let text = '', bytes = 0
    try {
      for (;;) {
        const chunk = await reader.read()
        if (chunk.done) break
        bytes += chunk.value.byteLength
        if (bytes > 4096) throw new Error('Readiness body exceeded its bound.')
        text += new TextDecoder().decode(chunk.value)
      }
      ready = response.status === 200 && JSON.parse(text).status === 'ok'
    } finally { await reader.cancel().catch(() => undefined) }
  } catch { /* Bounded negative readiness; no response body is exposed. */ }
  console.log(JSON.stringify({ ready, scope: 'external_generator_database_backed_website_health' }))
} else {
if (!Number.isInteger(config.requests) || config.requests < 1 || config.requests > 20
    || !(config.rps > 0 && config.rps <= 4) || !(config.duration >= 5 && config.duration <= 60)
    || (config.requests - 1) / config.rps > config.duration) throw new Error('HTTP fixture budget exceeded.')
const rows = [], pending = [], paths = ['/api/health', '/beats', '/explore', '/']
const before = performance.now()
for (let index = 0; index < config.requests; index++) {
  const delay = index / config.rps * 1000 - (performance.now() - before)
  if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay))
  while (pending.length >= 2) await Promise.race(pending)
  const request = (async () => {
    const start = performance.now(), row = { request: index, path: paths[index % paths.length] }
    let bytes = 0, limited = false
    try {
      const response = await fetch('http://app:3000' + row.path, {
        headers: { 'User-Agent': 'RORO-disposable-audio-acceptance/2026-10-14' },
        signal: AbortSignal.timeout(8000), redirect: 'manual' })
      const reader = response.body.getReader()
      try {
        for (;;) {
          const chunk = await reader.read()
          if (chunk.done) break
          bytes += chunk.value.byteLength
          if (bytes > 512 * 1024) { limited = true; break }
        }
      } finally { await reader.cancel().catch(() => undefined) }
      Object.assign(row, { status: response.status, bytes_observed: bytes, body_limited: limited })
    } catch (error) { row.failure_category = error.name }
    row.duration_ms = Math.round((performance.now() - start) * 1000) / 1000
    rows.push(row)
  })()
  pending.push(request)
  request.finally(() => pending.splice(pending.indexOf(request), 1))
}
await Promise.all(pending)
const durations = rows.map(row => row.duration_ms).sort((a, b) => a - b)
console.log(JSON.stringify({ requests: rows.sort((a, b) => a.request - b.request),
  elapsed_seconds: Math.round(performance.now() - before) / 1000,
  latency_ms: { p50: durations[Math.floor((durations.length - 1) * .5)],
    p95: durations[Math.ceil(durations.length * .95) - 1], worst: durations.at(-1) },
  sample_count: rows.length, percentile_method: 'nearest_rank',
  generator_scope: 'separate_internal_container_outside_website_service_budget',
  note: 'Small descriptive sample. The generator still shares the Docker host; no production capacity claim.' }))
}
