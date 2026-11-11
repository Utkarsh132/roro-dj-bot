import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { formatNotation } from './compiled/notation.js'

// The integration is three directories deeper than frontend/. Resolve the
// repository's shared fixture from this file, never from the caller's cwd.
const fixturePath = fileURLToPath(new URL('../../../../verification/notation.json', import.meta.url))
const fixtures = JSON.parse(readFileSync(fixturePath, 'utf8'))
assert(Array.isArray(fixtures) && fixtures.length > 0, 'shared notation fixture must be present')
for (const fixture of fixtures) assert.equal(formatNotation(fixture.input), fixture.expected, fixture.id)
for (const value of ['B$\\flat$ and $\\frac{60}{120}$', '\\(60 \\times 4 = 240\\)']) {
  for (let index = 0; index <= value.length; index++) assert.equal(typeof formatNotation(value.slice(0, index)), 'string')
}
console.log(`PASS: Legacy integration's own compiled notation module; ${fixtures.length} shared fixtures and streamed prefixes.`)
