import { cp, mkdir, readFile, writeFile, symlink, lstat } from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const site = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const embedded = resolve(site, 'integrations/dj-bot')
// Release exports contain the website-auth client only. Its own lockfile and
// dependencies make that build independent of the standalone development app.
const selfContained = process.argv.includes('--self-contained')
const original = selfContained ? embedded : resolve(site, '..', 'frontend')
await mkdir(embedded, { recursive: true })
// This is a maintained website-auth client. Re-copying standalone source here
// would restore its independent DJ login and silently break website access.
await readFile(resolve(embedded, 'src/api.ts'))
await readFile(resolve(embedded, 'src/App.tsx'))
if (!selfContained) await cp(resolve(original, 'public'), resolve(embedded, 'public'), { recursive: true })
const modules = resolve(embedded, 'node_modules')
try { await lstat(modules) } catch {
  if (selfContained) throw new Error('Run npm ci in integrations/dj-bot before the self-contained release build')
  await symlink(resolve(original, 'node_modules'), modules, 'dir')
}

// Snapshot only the website's self-hosted font faces, never its global CSS.
// Copying the font files makes this bundle independent of Next's build hashes
// and works in browsers that isolate embedded documents.
const fontCssFile = resolve(embedded, 'public/website-fonts.css')
try {
  // An isolated/reproducible release build must not depend on a running preview.
  // The existing reviewed font snapshot remains the fallback in either mode.
  if (process.argv.includes('--saved-font-snapshot')) throw new Error('Saved website font snapshot requested')
  const pageUrl = 'http://127.0.0.1:3000/lyrics'
  const page = await fetch(pageUrl, { signal: AbortSignal.timeout(15_000) })
  if (!page.ok) throw new Error('Website font page unavailable')
  const html = await page.text()
  const stylesheets = [...html.matchAll(/<link[^>]+href="([^"]+\.css(?:\?[^"]*)?)"[^>]*>/g)].map(match => new URL(match[1].replaceAll('&amp;', '&'), pageUrl))
  const rules = []
  const copied = new Map()
  await mkdir(resolve(embedded, 'public/fonts'), { recursive: true })
  for (const stylesheet of stylesheets) {
    if (stylesheet.origin !== new URL(pageUrl).origin) continue
    const css = await (await fetch(stylesheet)).text()
    for (let rule of css.match(/@font-face\s*\{[^}]+\}/g) || []) {
      if (!/font-family:\s*["']?(Space Grotesk|Bricolage Grotesque|Anton)/.test(rule)) continue
      for (const match of [...rule.matchAll(/url\(["']?([^"')]+)["']?\)/g)]) {
        const source = new URL(match[1], stylesheet)
        if (source.origin !== new URL(pageUrl).origin || !source.pathname.endsWith('.woff2')) throw new Error('Unexpected website font source')
        const name = basename(source.pathname)
        if (!copied.has(source.href)) {
          const response = await fetch(source)
          if (!response.ok) throw new Error('Website font unavailable')
          await writeFile(resolve(embedded, 'public/fonts', name), Buffer.from(await response.arrayBuffer()))
          copied.set(source.href, name)
        }
        rule = rule.replace(match[0], `url("/lyric-dj/fonts/${name}")`)
      }
      rules.push(rule)
    }
  }
  if (!rules.length) throw new Error('No website font faces found')
  await writeFile(fontCssFile, rules.join('\n'))
} catch (error) {
  // A saved snapshot allows rebuilding while the website is stopped.
  await readFile(fontCssFile).catch(() => { throw error })
  console.log('Using the saved website font snapshot.')
}

const { build } = await import(pathToFileURL(resolve(original, 'node_modules/vite/dist/node/index.js')).href)
const requireFromBot = createRequire(resolve(original, 'package.json'))
const { default: react } = await import(pathToFileURL(requireFromBot.resolve('@vitejs/plugin-react')).href)
await build({
  configFile: false,
  root: embedded,
  base: '/lyric-dj/',
  plugins: [react()],
  build: { outDir: resolve(site, 'public/lyric-dj'), emptyOutDir: true, sourcemap: false },
})
console.log('Website-auth DJ integration built. Maintained integration source was preserved.')
