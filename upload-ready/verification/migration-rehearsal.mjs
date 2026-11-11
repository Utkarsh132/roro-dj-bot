// Fresh synthetic PostgreSQL only. Never restores/downloads production data.
// Apply through guarded `local_release.py migrate-baseline`, then full migrate,
// then `fixture --phase migration-readback` before any fixture login changes.
import { readdir, mkdtemp, mkdir, cp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const parsed = new URL(process.env.DATABASE_URL)
if (process.env.RORO_RELEASE_FIXTURE !== 'roro-release-check-20261016'
  || parsed.hostname !== 'postgres' || parsed.pathname !== '/roro_release_check_20261016'
  || process.env.APP_ENV !== 'demo' || process.env.STORAGE_DRIVER !== 'local'
  || process.env.PAYMENT_PROVIDER !== 'simulated' || process.env.EMAIL_DRIVER !== 'file') {
  throw Error('Isolated migration environment refused')
}
const { default: pg } = await import('/app/node_modules/pg/lib/index.js')
const client = new pg.Client({ connectionString: process.env.DATABASE_URL })
const temporary = await mkdtemp(path.join(tmpdir(), 'roro-release-baseline-'))
try {
  await client.connect()
  const schema = await client.query("SELECT count(*)::int AS count FROM information_schema.tables WHERE table_schema='public'")
  if (schema.rows[0].count !== 0) throw Error('Baseline rehearsal requires a fresh empty isolated schema')
  const source = '/app/prisma/migrations'
  const entries = (await readdir(source, { withFileTypes: true }))
    .filter(entry => entry.isDirectory() && /^\d{14}_/.test(entry.name) && entry.name < '20261000000000')
    .map(entry => entry.name).sort()
  if (entries.length < 1) throw Error('Historical migrations missing from package')
  const migrations = path.join(temporary, 'migrations')
  await mkdir(migrations)
  await cp(path.join(source, 'migration_lock.toml'), path.join(migrations, 'migration_lock.toml'), { recursive: true })
  for (const entry of entries) await cp(path.join(source, entry), path.join(migrations, entry), { recursive: true })
  const config = path.join(temporary, 'prisma.config.mjs')
  await writeFile(config, `import {defineConfig} from '/app/node_modules/prisma/config.js';\nexport default defineConfig({schema:'/app/prisma/schema.prisma',migrations:{path:${JSON.stringify(migrations)}},datasource:{url:process.env.DATABASE_URL}});\n`)
  execFileSync(process.execPath, ['/app/node_modules/prisma/build/index.js', 'migrate', 'deploy', '--config', config],
    { cwd: '/app', env: process.env, timeout: 120000, stdio: 'pipe' })
  execFileSync(process.execPath, ['--import', 'tsx', '--conditions=react-server', '/release-verification/fixture.mjs', 'baseline'],
    { cwd: '/app', env: process.env, timeout: 30000, stdio: 'pipe' })
  console.log(JSON.stringify({ synthetic_baseline_created: true, historical_migration_count: entries.length,
    old_schema_cutoff: 'before October 2026', synthetic_accounts: 2, real_production_snapshot: false,
    next: 'Apply full packaged migrations, then run migration-readback before login/processing.' }))
} catch {
  console.error(JSON.stringify({ migration_baseline_failed: true, category: 'isolated_rehearsal_failed' }))
  process.exitCode = 1
} finally {
  await client.end().catch(() => {}); await rm(temporary, { recursive: true, force: true })
}
