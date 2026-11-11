import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const directory = await mkdtemp(join(tmpdir(), 'roro-visualizer-check-'))
try {
  const output = join(directory, 'check.cjs')
  await build({ entryPoints: ['verification/visualizer-check.tsx'], bundle: true, platform: 'node', outfile: output, external: ['@react-three/fiber', 'three'] })
  execFileSync(process.execPath, [output], { stdio: 'inherit' })
} finally { await rm(directory, { recursive: true, force: true }) }
