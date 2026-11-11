/** Operator-only numeric snapshot. No cookies, account IDs, filenames or keys leave this process. */
import { createHash } from 'node:crypto'
import { db } from '../src/lib/db'
import { getEnv } from '../src/lib/env'
import { getStorage } from '../src/lib/storage'

async function run() {
  const env = getEnv(); const url = new URL(env.databaseUrl)
  if (url.hostname !== '127.0.0.1' || url.port !== '55434' || url.pathname !== '/roro'
    || env.storage.driver !== 'local' || env.email.driver !== 'file' || env.payments.provider !== 'simulated') {
    throw Error('This local readiness collector requires the verified isolated loopback configuration')
  }
  const rows = await db.$queryRaw<Array<{ status: string; count: bigint }>>`SELECT status::text, count(*) FROM "JobRecord" GROUP BY status`
  const oldest = await db.$queryRaw<Array<{ seconds: number | null }>>`SELECT EXTRACT(EPOCH FROM (now()-min("createdAt")))::float AS seconds FROM "JobRecord" WHERE status IN ('PENDING','FAILED') AND "runAt" <= now()`
  const counts = Object.fromEntries(rows.map(row => [row.status, Number(row.count)]))
  const storage = { checked: 0, missing: 0, mismatched: 0, errors: 0, largeSkipped: 0, bytesStreamed: 0 }
  const assets = await db.asset.findMany({ where: { status: 'READY' }, orderBy: { createdAt: 'desc' }, take: 4,
    select: { storageKey: true, byteSize: true, sha256: true } })
  const driver = await getStorage()
  for (const asset of assets) {
    try {
      const stat = await driver.stat(asset.storageKey)
      if (!stat) { storage.missing++; continue }
      if (stat.byteSize !== asset.byteSize) { storage.mismatched++; continue }
      if (stat.byteSize > 32 * 1024 * 1024) { storage.largeSkipped++; continue }
      const signal = AbortSignal.timeout(10_000); const reader = (await driver.openRead(asset.storageKey, { signal })).getReader()
      let bytes = 0; const hash = createHash('sha256')
      try {
        while (true) { const chunk = await reader.read(); if (chunk.done) break; bytes += chunk.value.byteLength
          if (bytes > 32 * 1024 * 1024) throw Error('Storage sample exceeded its fixed byte cap')
          hash.update(chunk.value) }
      } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
      storage.checked++; storage.bytesStreamed += bytes
      if (bytes !== asset.byteSize || hash.digest('hex') !== asset.sha256) storage.mismatched++
    } catch { storage.errors++ }
  }
  console.log(JSON.stringify({ queue: { pending: counts.PENDING ?? 0, running: counts.RUNNING ?? 0,
    failed: counts.FAILED ?? 0, dead: counts.DEAD ?? 0, oldest_runnable_seconds: oldest[0]?.seconds ?? 0 }, storage }))
}
run().catch(() => { console.log(JSON.stringify({ collection_errors: 1 })); process.exitCode = 1 }).finally(async () => db.$disconnect())
