import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const site = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const embedded = resolve(site, 'integrations/dj-bot')
const original = resolve(site, '../frontend')
const nativeSource = resolve(site, 'src/components/lyrics/copilot')
const previousSources = [resolve(embedded, 'src'), resolve(original, 'src')]
const within = (root, file) => {
  const part = relative(root, file)
  return part !== '..' && !part.startsWith('../') && !isAbsolute(part)
}

// Reuse the existing assertions unchanged, but resolve their client/component
// imports to the native workspace rather than the former standalone clients.
const nativeImports = {
  name: 'verify-native-copilot-imports',
  setup(builder) {
    builder.onResolve({ filter: /.*/ }, async args => {
      if (args.pluginData?.nativeVerificationResolved) return
      const resolved = await builder.resolve(args.path, {
        importer: args.importer,
        resolveDir: args.resolveDir,
        kind: args.kind,
        pluginData: { nativeVerificationResolved: true },
      })
      if (resolved.errors.length) return { errors: resolved.errors, warnings: resolved.warnings }
      const previous = previousSources.find(root => within(root, resolved.path))
      if (previous) return { path: resolve(nativeSource, relative(previous, resolved.path)) }
    })
  },
}

const suites = [
  { name: 'website-auth', cwd: embedded, entry: resolve(embedded, 'verification/website-auth-check.ts') },
  { name: 'beta-notice-and-memory', cwd: embedded, entry: resolve(embedded, 'verification/beta-check.tsx') },
  { name: 'audio', cwd: embedded, entry: resolve(embedded, 'verification/audio-check.tsx') },
  {
    // The integration has no evidence-check copy; preserve the original suite.
    // Its older API received CSRF in JSON, so supply the website cookie/browser
    // environment expected by the native API without changing its assertions.
    name: 'evidence', cwd: original, entry: resolve(original, 'verification/evidence-check.tsx'),
    bootstrap: `Object.assign(globalThis, { window: Object.assign(new EventTarget(), { location: { origin: 'http://localhost:3000' } }), document: { cookie: 'roro_csrf=fixture-csrf' } });`,
  },
  { name: 'text-rendering', cwd: original, entry: resolve(original, 'verification/render-check.tsx') },
]

const directory = await mkdtemp(join(tmpdir(), 'roro-native-copilot-'))
const failures = []
try {
  for (const suite of suites) {
    console.log(`\nNative Copilot: ${suite.name}`)
    try {
      const output = join(directory, `${suite.name}.cjs`)
      const result = await build({
        absWorkingDir: site,
        entryPoints: [suite.entry],
        bundle: true,
        platform: 'node',
        format: 'cjs',
        jsx: 'automatic',
        outfile: output,
        metafile: true,
        plugins: [nativeImports],
        // Both old test locations must use the website's React renderer/runtime.
        alias: { react: resolve(site, 'node_modules/react'), 'react-dom': resolve(site, 'node_modules/react-dom') },
        ...(suite.bootstrap ? { banner: { js: suite.bootstrap } } : {}),
      })
      const inputs = Object.keys(result.metafile.inputs).map(file => resolve(site, file))
      assert(inputs.some(file => within(nativeSource, file)), 'Suite must exercise native Copilot source.')
      assert(!inputs.some(file => previousSources.some(root => within(root, file))), 'Suite must not bundle the former client source.')
      execFileSync(process.execPath, [output], { cwd: suite.cwd, stdio: 'inherit' })
    } catch (error) {
      failures.push(suite.name)
      console.error(`FAIL: native ${suite.name}: ${error.message}`)
    }
  }
} finally {
  await rm(directory, { recursive: true, force: true })
}

if (failures.length) {
  console.error(`Native Copilot verification failed: ${failures.join(', ')}.`)
  process.exitCode = 1
} else {
  console.log(`\nPASS: all ${suites.length} verification suites exercised native Copilot modules; temporary bundles removed.`)
}
