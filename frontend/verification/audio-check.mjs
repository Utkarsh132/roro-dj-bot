import { build } from "esbuild";
import { execFileSync } from "node:child_process";
await build({ entryPoints: ["verification/audio-check.tsx"], bundle: true, platform: "node", jsx: "automatic",
  define: { "import.meta.env.VITE_API_URL": '""' }, outfile: "verification/compiled/audio-check.cjs" });
execFileSync(process.execPath, ["verification/compiled/audio-check.cjs"], { stdio: "inherit" });
