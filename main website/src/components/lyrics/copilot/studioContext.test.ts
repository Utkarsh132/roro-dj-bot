import { describe, expect, it } from 'vitest'
import { snapshotStudioContext as embedded } from './studioContext'
import { snapshotStudioContext as standalone } from '../../../../../frontend/src/studioContext'
import { snapshotStudioContext as legacy } from '../../../../integrations/dj-bot/src/studioContext'

const bands = [60, 120, 250, 500, 1000, 2000, 4000, 8000]
const variants = [
  ['embedded', embedded],
  ['standalone', standalone],
  ['legacy', legacy],
] as const

for (const [name, snapshot] of variants) describe(`${name} visible Studio request context`, () => {
  const live = () => ({ gains: bands.map(() => 0), playing: false, time: 0 })

  it('keeps unvisited/no-file ordinary chat free of default Studio context', () => {
    expect(snapshot({ opened: false, file: null, live: live() }, bands)).toBeNull()
  })

  it('sends an opened Studio cut without falsely claiming a loaded/measured file', () => {
    const controls = live(); controls.gains[0] = -4
    const context = snapshot({ opened: true, file: null, live: controls }, bands)
    expect(context).toMatchObject({ filename: '', metrics: null, eq_db: { '60': -4, '120': 0 }, eq_filter_type: 'peaking', eq_q: 1.1 })
  })

  it('includes a loaded file and playback state even before Studio is visited', () => {
    const controls = { ...live(), playing: true, time: 4.5 }
    expect(snapshot({ opened: false, file: { name: 'synthetic.wav' }, live: controls }, bands)).toMatchObject({
      filename: 'synthetic.wav', metrics: null, playing: true, position_seconds: 4.5,
    })
  })

  it('retains explicit flat zero values rather than treating them as absent', () => {
    expect(snapshot({ opened: true, file: null, live: live() }, bands)?.eq_db).toEqual(Object.fromEntries(bands.map(hz => [String(hz), 0])))
  })

  it('freezes the submitted gain/time values against later live-control changes', () => {
    const controls = live(); controls.gains[0] = -4; controls.time = 2
    const context = snapshot({ opened: true, file: null, live: controls }, bands)
    controls.gains[0] = 6; controls.time = 8
    expect(context?.eq_db['60']).toBe(-4)
    expect(context?.position_seconds).toBe(2)
  })

  it('can retain visible controls for a new conversation after the old file is cleared', () => {
    const controls = live(); controls.gains[0] = -4
    expect(snapshot({ opened: true, file: { name: 'old.wav' }, live: controls }, bands)?.filename).toBe('old.wav')
    const next = snapshot({ opened: true, file: null, live: controls }, bands)
    expect(next?.filename).toBe('')
    expect(next?.eq_db['60']).toBe(-4)
  })

})
