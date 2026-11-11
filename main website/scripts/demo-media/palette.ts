/**
 * Deterministic randomness and colour for demo-media generation.
 *
 * Everything here must be a pure function of a seed string. Math.random and
 * Date.now are deliberately unused: the demo dataset has to rebuild
 * byte-identically, otherwise the attribution manifest's hashes are meaningless
 * and every regeneration churns the repo.
 */

/** FNV-1a — small, fast, and stable across runs and platforms. */
export function hashSeed(seed: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/** mulberry32 — a compact PRNG with good distribution for visual work. */
export function createRng(seed: string): () => number {
  let state = hashSeed(seed)
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export interface Rng {
  next: () => number
  between: (min: number, max: number) => number
  int: (min: number, max: number) => number
  pick: <T>(items: readonly T[]) => T
  bool: (probability?: number) => boolean
}

export function rngFor(seed: string): Rng {
  const next = createRng(seed)
  const between = (min: number, max: number) => min + next() * (max - min)
  return {
    next,
    between,
    int: (min: number, max: number) => Math.floor(between(min, max + 1)),
    pick: <T,>(items: readonly T[]) => items[Math.floor(next() * items.length)],
    bool: (probability = 0.5) => next() < probability,
  }
}

/**
 * Roro's demo palette. Hues are anchored to the product's identity — warm amber
 * and violet against deep, warm-tinted near-black — while each family shifts
 * enough that a grid of fifty covers does not read as one repeated image.
 */
export interface Palette {
  name: string
  ground: string
  shades: string[]
  accent: string
  highlight: string
}

export const PALETTES: readonly Palette[] = [
  {
    name: 'ember',
    ground: '#140f0a',
    shades: ['#2b1a0d', '#5c3411', '#a85a18', '#e08a2c'],
    accent: '#f5a83c',
    highlight: '#ffd79a',
  },
  {
    name: 'dusk',
    ground: '#0e0c16',
    shades: ['#1d1830', '#3a2c63', '#6247a8', '#8f6fd6'],
    accent: '#a983f0',
    highlight: '#dcc9ff',
  },
  {
    name: 'signal',
    ground: '#0b1014',
    shades: ['#12242b', '#1b4650', '#2c7a83', '#3fb0ad'],
    accent: '#57d6c4',
    highlight: '#b6f3e6',
  },
  {
    name: 'rosewood',
    ground: '#150b0e',
    shades: ['#2e1319', '#5f1f2c', '#9c3247', '#cf5a6b'],
    accent: '#e87f8c',
    highlight: '#ffc9cf',
  },
  {
    // Kept cool and graphite-leaning, but saturated enough to survive the
    // vignette — a purely neutral ramp composited down to a grey box.
    name: 'basalt',
    ground: '#0c0d12',
    shades: ['#1b1f2e', '#333a57', '#5a6490', '#8a95c8'],
    accent: '#9fb0ff',
    highlight: '#dfe6ff',
  },
  {
    name: 'chlorophyll',
    ground: '#0a1210',
    shades: ['#12261f', '#1c4a35', '#2d7a51', '#49ad72',],
    accent: '#68d295',
    highlight: '#c2f2d5',
  },
  {
    name: 'cobalt',
    ground: '#080e1a',
    shades: ['#101f38', '#183a68', '#2358a3', '#3d84dd'],
    accent: '#5fa5f5',
    highlight: '#b9d9ff',
  },
  {
    name: 'sulphur',
    ground: '#12110a',
    shades: ['#242013', '#4b4218', '#847125', '#c0a534'],
    accent: '#dcc04a',
    highlight: '#f5e6a8',
  },
]

export function paletteFor(seed: string): Palette {
  return PALETTES[hashSeed(seed) % PALETTES.length]
}

/** Escape text before it goes into generated SVG markup. */
export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}
