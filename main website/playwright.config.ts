import { defineConfig, devices } from '@playwright/test'

/**
 * E2E configuration.
 *
 * Tests run against a dev server the config starts itself, reusing an already
 * running one locally so a developer's server is not killed mid-session. CI
 * gets retries and a single worker because the suite shares one database —
 * parallel workers would race on the seeded rows.
 */
const PORT = Number(process.env.E2E_PORT ?? 3000)
const BASE_URL = process.env.E2E_BASE_URL ?? `http://localhost:${PORT}`
const isCI = Boolean(process.env.CI)

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  timeout: 45_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: isCI ? 1 : undefined,
  retries: isCI ? 2 : 0,
  forbidOnly: isCI,
  reporter: isCI ? [['github'], ['html', { open: 'never' }]] : [['list']],

  use: {
    baseURL: BASE_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },

  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    // A mobile viewport catches layout regressions the desktop run cannot:
    // the fixed player and bottom nav share the bottom edge on small screens.
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],

  webServer: {
    command: 'npm run dev',
    // The suite signs in repeatedly; the production-shaped login limit would
    // throttle the tests rather than an attacker. Refused in production.
    env: { RATE_LIMIT_DISABLED: '1' },
    url: BASE_URL,
    reuseExistingServer: !isCI,
    timeout: 120_000,
  },
})
