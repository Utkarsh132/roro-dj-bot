/**
 * Test stub for the `server-only` guard.
 *
 * The real package's default entry throws on import — that is its whole job, to
 * stop server modules being pulled into a client bundle. Under Vitest there is
 * no client/server boundary, so the guard is aliased to this empty module
 * (see vitest.config.ts) and the modules it protects import cleanly.
 */
export {}
