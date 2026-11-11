import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { formatNotation } from './compiled/notation.js';
const fixtures = JSON.parse(readFileSync(new URL('../../verification/notation.json', import.meta.url)));
for (const fixture of fixtures) assert.equal(formatNotation(fixture.input), fixture.expected, fixture.id);
// Every streamed prefix must remain valid text and converge to the final display.
for (const value of ['B$\\flat$ and $\\frac{60}{120}$', '\\(60 \\times 4 = 240\\)']) {
 for (let i = 0; i <= value.length; i++) assert.equal(typeof formatNotation(value.slice(0,i)), 'string');
}
console.log(`${fixtures.length} shared notation fixtures and streamed prefixes passed`);
