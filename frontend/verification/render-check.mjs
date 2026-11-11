import {build} from "esbuild";
import {execFileSync} from "node:child_process";
await build({entryPoints:["verification/render-check.tsx"],bundle:true,platform:"node",jsx:"automatic",outfile:"verification/compiled/render-check.cjs"});
execFileSync(process.execPath,["verification/compiled/render-check.cjs"],{stdio:"inherit"});
