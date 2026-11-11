import { strict as assert } from 'node:assert'
import { renderToStaticMarkup } from 'react-dom/server'
import { Visualizer3D } from '../src/Visualizer3D'

let reduced = false
let graphicsProbes = 0
Object.assign(globalThis, {
  window: { matchMedia: () => ({ matches: reduced }) },
  document: { documentElement: { dataset: {} }, createElement: () => { graphicsProbes++; return { getContext: () => ({}) } } },
  getComputedStyle: () => ({ getPropertyValue: () => '' }),
})
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { hardwareConcurrency: 8, deviceMemory: 8 } })
const simple = renderToStaticMarkup(<Visualizer3D analyser={null} playing={false} fallback={<span>Simple audio view</span>} />)
assert(simple.includes('Simple audio view'))
assert(!simple.includes('<button'))
assert(!simple.includes('3D audio-reactive visualizer'))
assert(!Object.keys(require.cache).some((path) => /react-three|three[\\/]build/.test(path)))
assert.equal(graphicsProbes, 0, 'Before visibility is observed, Studio must not allocate a graphics context')
reduced = true
const accessible = renderToStaticMarkup(<Visualizer3D analyser={null} playing={false} fallback={<span>Simple audio view</span>} />)
assert(accessible.includes('Simple audio view'))
assert(!accessible.includes('Show animated view'))
assert(!accessible.includes('<button'))
const hidden = renderToStaticMarkup(<Visualizer3D visible={false} analyser={null} playing={false} fallback={<span>Simple audio view</span>} />)
assert(hidden.includes('Simple audio view') && !hidden.includes('<button'))
assert.equal(graphicsProbes, 0)
console.log('PASS: Studio has no view switch; pre-visibility and hidden rendering do not import Three or allocate WebGL.')
