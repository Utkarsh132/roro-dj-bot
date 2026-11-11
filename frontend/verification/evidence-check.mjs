import { build } from "esbuild";
import { execFileSync } from "node:child_process";
await build({ entryPoints: ["verification/evidence-check.tsx"], bundle: true, platform: "node", jsx: "automatic",
  define: { "import.meta.env.VITE_API_URL": '""' }, outfile: "verification/compiled/evidence-check.cjs" });
execFileSync(process.execPath, ["verification/compiled/evidence-check.cjs"], { stdio: "inherit" });
