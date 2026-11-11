import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

// This helper bundles the integration's own components/API and React runtime.
// It deliberately does not delegate assertions to frontend's compiled bundle.
export async function runComponentCheck(name, requiredInputs) {
  const verification = fileURLToPath(new URL('.', import.meta.url))
  const application = resolve(verification, '..')
  const repository = fileURLToPath(new URL('../../../../', import.meta.url))
  const sharedFixture = join(repository, 'verification', 'theory-evidence.json')
  assert(existsSync(sharedFixture), 'repository shared theory-evidence fixture must exist')
  const directory = await mkdtemp(join(tmpdir(), 'roro-legacy-' + name + '-'))
  try {
    const output = join(directory, 'check.cjs')
    const result = await build({ absWorkingDir: application, entryPoints: [join(verification, name + '.tsx')],
      bundle: true, platform: 'node', jsx: 'automatic', outfile: output, metafile: true,
      define: { __RORO_SHARED_THEORY_FIXTURE__: JSON.stringify(sharedFixture) } })
    const inputs = new Set(Object.keys(result.metafile.inputs).map(input => resolve(application, input)))
    for (const input of requiredInputs) assert(inputs.has(join(application, input)), 'check must bundle its own legacy ' + input)
    const otherFrontend = join(repository, 'frontend', 'src') + sep
    assert([...inputs].every(input => !input.startsWith(otherFrontend)), 'legacy check must not import the primary frontend implementation')
    execFileSync(process.execPath, [output], { cwd: application, stdio: 'inherit' })
  } finally { await rm(directory, { recursive: true, force: true }) }
}
