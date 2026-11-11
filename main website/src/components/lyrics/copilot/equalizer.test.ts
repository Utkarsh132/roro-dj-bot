import { describe, expect, it, vi } from 'vitest'
import * as eq from './equalizer'
import * as standalone from '../../../../../frontend/src/equalizer'
import * as legacy from '../../../../integrations/dj-bot/src/equalizer'
import { snapshotStudioContext } from './studioContext'
for (const [name, e] of [['website',eq],['standalone',standalone],['embedded',legacy]] as const) describe(`${name} eight-band EQ`, () => {
  it('keeps exactly8defaultbands and a flat response', () => {
    const s=e.flatEqSettings();expect(s.bands.map(b=>b.frequencyHz)).toEqual([60,120,250,500,1000,2000,4000,8000]);expect(e.predictedEqResponse(s).every(p=>Math.abs(p.db)<1e-9)).toBe(true)
  })
  it.each([0,1,2,3,4,5,6,7])('computes isolatedband%i centreboost/cut without changing neighbours',i=>{
    const s=e.flatEqSettings();s.bands[i].gainDb=6;expect(e.predictedEqResponse(s,48000,Float32Array.of(s.bands[i].frequencyHz))[0].db).toBeCloseTo(6,5)
    s.bands[i].gainDb=-6;expect(e.predictedEqResponse(s,48000,Float32Array.of(s.bands[i].frequencyHz))[0].db).toBeCloseTo(-6,5);expect(s.bands.filter(b=>b.gainDb!==0)).toHaveLength(1)
  })
  it('bypasses flat while retaining centres/gains/Q/trim and restores the same response',()=>{
    const s=e.flatEqSettings();s.bands[3]={...s.bands[3],gainDb:-8,frequencyHz:590,q:3};s.outputGainDb=-4;const before=e.predictedEqResponse(s);const b={...s,bypassed:true};expect(e.predictedEqResponse(b).every(p=>p.db===0)).toBe(true);expect(e.predictedEqResponse({...b,bypassed:false})).toEqual(before);expect(b.bands).toEqual(s.bands);expect(b.outputGainDb).toBe(-4)
  })
  it('reproduces preset values and keeps chosen bypass state',()=>{
    const s={...e.flatEqSettings(),bypassed:true};for(const p of e.EQ_PRESETS){const n=e.applyEqPreset(s,p.id);expect(n.bands.map(b=>b.gainDb)).toEqual(p.gains);expect(n.outputGainDb).toBe(p.outputGainDb);expect(n.bypassed).toBe(true)}expect(s.bands.every(b=>b.gainDb===0)).toBe(true)
  })
  it('bounds invalid controls and low sample rate without NaN',()=>{
    const s=e.flatEqSettings();s.bands[0]={type:'peaking',frequencyHz:Infinity,gainDb:NaN,q:-5};s.outputGainDb=Infinity;const n=e.normalizeEqSettings(s,8000);expect(n.bands[0]).toEqual({type:'peaking',frequencyHz:60,gainDb:0,q:.2});expect(n.bands).toHaveLength(8);expect(n.bands.every(b=>Number.isFinite(b.frequencyHz)&&b.frequencyHz<=3600)).toBe(true)
  })
  it('measures samples for silence/RMS/peak/headroom without inventing LUFS/truepeak',()=>{
    const n=e.sampleLevel(Float32Array.of(.5,-.5));expect(n).toMatchObject({clipped:false,peak:.5});expect(n.peakDbfs).toBeCloseTo(-6.0206,3);expect(n.rmsDbfs).toBeCloseTo(-6.0206,3);expect(e.sampleLevel(Float32Array.of(1.2,-.5)).clipped).toBe(true);expect(e.sampleLevel(Float32Array.of(1.2,-.5)).headroomDb).toBeLessThan(0);expect(e.sampleLevel([]).peakDbfs).toBe(-Infinity)
  })
})
function param(value = 0) { return { value, cancelAndHoldAtTime: vi.fn(), cancelScheduledValues: vi.fn(), setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() } }
function mockNode(kind: string) { return { kind, connect: vi.fn<(to: unknown, output?: number) => void>(), disconnect: vi.fn(), gain: param(kind === 'gain' ? 1 : 0), frequency: param(350), Q: param(1), getFrequencyResponse: vi.fn((_frequency: Float32Array, magnitude: Float32Array, phase: Float32Array) => { magnitude.fill(1); phase.fill(0) }) } }
function fixture() {
  const created: ReturnType<typeof mockNode>[] = []
  const node = (kind: string) => { const next = mockNode(kind); created.push(next); return next }
  const context = { sampleRate: 48000, currentTime: 2, destination: node('destination'), createGain: () => node('gain'), createChannelSplitter: vi.fn(() => node('splitter')), createAnalyser: () => node('analyser'), createBiquadFilter: vi.fn(() => node('filter')) }
  return { context, source: node('source'), created }
}
describe('stereo graph and smoothing', () => {
  it('uses eight filters and independent stereo silent taps outside main routing', () => {
    const { context, source, created } = fixture()
    const graph = eq.buildEqGraph(context as unknown as BaseAudioContext, source as unknown as AudioNode, eq.flatEqSettings(), .8)
    expect(context.createBiquadFilter).toHaveBeenCalledTimes(8); expect(context.createChannelSplitter).toHaveBeenCalledTimes(2)
    expect(source.connect.mock.calls.some(call => call[0] === graph.filters[0])).toBe(true)
    expect(graph.filters.every(filter => filter.channelCountMode === 'max' && filter.channelInterpretation === 'speakers')).toBe(true)
    expect(graph.inputMeters).toHaveLength(2); expect(graph.outputMeters).toHaveLength(2)
    for (const split of created.filter(item => item.kind === 'splitter')) expect(split.connect.mock.calls.map(call => call[1])).toEqual([0, 1])
    const visualizer = created.filter(item => item.kind === 'analyser').at(-1)!
    expect(visualizer.connect).toHaveBeenCalledWith(context.destination)
  })
  it('rapid updates replace ramps and create no extra nodes; dispose is idempotent', () => {
    const { context, source, created } = fixture(), settings = eq.flatEqSettings()
    const graph = eq.buildEqGraph(context as unknown as BaseAudioContext, source as unknown as AudioNode, settings, .8), count = created.length
    for (let i = 0; i < 20; i++) { settings.bands[0].gainDb = i % 12 - 6; graph.update(settings, .8) }
    expect(created).toHaveLength(count)
    const firstFilter = created.find(item => item.kind === 'filter')!
    expect(firstFilter.gain.cancelAndHoldAtTime).toHaveBeenCalledTimes(20)
    expect(firstFilter.gain.linearRampToValueAtTime).toHaveBeenLastCalledWith(1, 2.025)
    graph.response(); expect(created.filter(item => item.kind === 'filter').every(filter => filter.getFrequencyResponse.mock.calls.length === 1)).toBe(true)
    graph.dispose(); graph.dispose(); expect(created.filter(node => node.kind !== 'destination').every(node => node.disconnect.mock.calls.length === 1)).toBe(true)
    expect(() => graph.update(settings, .5)).toThrow('closed')
  })
  it('uses the supported fallback when cancelAndHoldAtTime is absent', () => {
    const parameter = param(.6); Reflect.deleteProperty(parameter, 'cancelAndHoldAtTime')
    eq.smoothAudioParam(parameter as unknown as AudioParam, .1, 5)
    expect(parameter.cancelScheduledValues).toHaveBeenCalledWith(5); expect(parameter.setValueAtTime).toHaveBeenCalledWith(.6, 5); expect(parameter.linearRampToValueAtTime).toHaveBeenCalledWith(.1, 5.025)
  })
})
it('freezes full chain/Q/bypass/trim/volume/sample-rate without numeric audio evidence', () => {
  const settings = eq.flatEqSettings(); settings.bands[0] = { type: 'peaking', frequencyHz: 70, gainDb: -4, q: 2.5 }
  const live = { gains: settings.bands.map(band => band.gainDb), bands: settings.bands, bypassed: true, outputGainDb: -3, volume: .7, sampleRateHz: 44100, playing: false, time: 3 }
  const snapshot = snapshotStudioContext({ opened: true, file: null, live }, eq.EQ_FREQUENCIES)!
  expect(snapshot.eq_bands).toHaveLength(8); expect(snapshot.eq_bands![0]).toEqual({ type: 'peaking', frequency_hz: 70, gain_db: -4, q: 2.5 })
  expect(snapshot).toMatchObject({ eq_bypassed: true, output_gain_db: -3, playback_volume: .7, eq_sample_rate_hz: 44100, metrics: null, eq_db: { '70': -4 } })
  expect(snapshot.eq_q).toBeUndefined(); settings.bands[0].gainDb = 5; expect(snapshot.eq_bands![0].gain_db).toBe(-4)
})
