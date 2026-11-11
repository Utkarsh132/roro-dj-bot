import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const rootDir = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    // Integration tests own their own database lifecycle and are slower.
    testTimeout: 20_000,
    // `server-only` must be transformed rather than externalised, so the
    // resolve conditions below actually apply to it.
    server: { deps: { inline: ['server-only'] } },
  },
  resolve: {
    tsconfigPaths: true,
    conditions: ['react-server', 'node'],
    alias: {
      // Most of src/lib is server code guarded by `import 'server-only'`, whose
      // default entry throws by design. Export conditions alone are not applied
      // consistently across Vitest's SSR pipeline, and the package does not
      // expose its empty stub as a subpath, so the guard is aliased to a local
      // no-op instead.
      'server-only': path.resolve(rootDir, 'test/stubs/server-only.ts'),
    },
  },
})
