import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Prisma's generated client. Linting it produces thousands of findings
    // about code nobody writes or edits, which buries the real ones.
    "src/generated/**",
    // Vite's DJ Copilot output is regenerated from integrations/dj-bot/src.
    // Keep that source linted; minified vendor/application bundles are artifacts.
    "public/lyric-dj/**",
    "integrations/dj-bot/dist/**",
    ".storage/**",
    // Private local launchers and evaluation fixtures are not product source.
    ".local/**",
    "playwright-report/**",
    "test-results/**",
  ]),
]);

export default eslintConfig;
