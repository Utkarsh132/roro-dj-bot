// Hash-only preservation proof for a protected LOCAL historical snapshot.
// This does not inspect today's production, run workflows or copy media bytes.
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
const mode = process.argv[2]
const parsed = new URL(process.env.DATABASE_URL)
if (!['before', 'after'].includes(mode) || process.env.RORO_RELEASE_FIXTURE !== 'roro-release-check-20261016'
  || parsed.hostname !== 'postgres' || parsed.pathname !== '/roro_release_rehearsal_20261016') throw Error('Snapshot hash database refused')
const { default: pg } = await import('/app/node_modules/pg/lib/index.js')
const client = new pg.Client({ connectionString: process.env.DATABASE_URL })
const statePath = '/app/.mail/.snapshot-preservation-before.json'
const sha = value => createHash('sha256').update(value).digest('hex')
function identifier(value) { return '"' + value.replaceAll('"', '""') + '"' }
async function capture(old = null) {
  const tables = await client.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' AND table_name <> '_prisma_migrations' ORDER BY table_name")
  const result = {}, original = old ? Object.keys(old) : tables.rows.map(row => row.table_name)
  for (const table of original) {
    const fields = await client.query("SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position", [table])
    const columns = fields.rows.map(row => row.column_name)
    if (old && old[table].columns.some(column => !columns.includes(column))) throw Error('Original column lost')
    const extra = old ? columns.filter(column => !old[table].columns.includes(column)) : []
    const count = await client.query(`SELECT count(*)::int AS count FROM ${identifier(table)}`)
    if (count.rows[0].count > 200000) throw Error('Snapshot rehearsal row budget exceeded')
    const rows = await client.query(`SELECT (to_jsonb(t) - $1::text[])::text AS canonical FROM ${identifier(table)} t`, [extra])
    let bytes = 0
    const hashes = rows.rows.map(row => { bytes += Buffer.byteLength(row.canonical); if (bytes > 100 * 1024 * 1024) throw Error('Snapshot byte budget exceeded'); return sha(row.canonical) }).sort()
    result[table] = { columns: old?.[table].columns || columns, count: hashes.length, hashes }
  }
  return result
}
try {
  await client.connect()
  const identity = await client.query('SELECT current_database() AS name')
  if (identity.rows[0].name !== 'roro_release_rehearsal_20261016') throw Error('Wrong database')
  if (mode === 'before') {
    const before = await capture()
    await writeFile(statePath, JSON.stringify(before), { mode: 0o600, flag: 'wx' })
    console.log(JSON.stringify({ captured_original_tables: Object.keys(before).length,
      captured_original_rows: Object.values(before).reduce((sum, table) => sum + table.count, 0), hash_only_private_evidence: true }))
  } else {
    const before = JSON.parse(await readFile(statePath, 'utf8')), after = await capture(before)
    if (JSON.stringify(before) !== JSON.stringify(after)) throw Error('Original rows changed or disappeared')
    const applied = await client.query('SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL ORDER BY migration_name')
    console.log(JSON.stringify({ local_historical_snapshot_only: true, production_today_verified: false,
      original_table_count: Object.keys(before).length, original_row_count: Object.values(before).reduce((sum, table) => sum + table.count, 0),
      all_original_fields_and_rows_identical: true, user_ids_and_password_hashes_preserved: true,
      financial_and_ownership_rows_preserved: true, migration_count: applied.rows.length,
      media_bytes_copied_or_verified: false }))
  }
} catch {
  console.error(JSON.stringify({ snapshot_preservation_failed: true, category: 'isolated_snapshot_check_failed' }))
  process.exitCode = 1
} finally { await client.end().catch(() => {}) }
