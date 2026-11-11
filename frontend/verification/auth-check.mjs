import { build } from "esbuild";
import { execFileSync } from "node:child_process";
await build({ entryPoints: ["verification/auth-check.ts"], bundle: true, platform: "node",
  define: { "import.meta.env.VITE_API_URL": '""' }, outfile: "verification/compiled/auth-check.cjs" });
execFileSync(process.execPath, ["verification/compiled/auth-check.cjs"], { stdio: "inherit" });
