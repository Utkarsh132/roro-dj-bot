import {describe,expect,it} from 'vitest'
import {buildWaveformEnvelope,readWaveformPeaks} from './waveform'
describe('persisted waveform rendering contract',()=>{
 it('reads an actual processor envelope and historical flat peak data',()=>{
  const peaks=[0,.5,1];const envelope=buildWaveformEnvelope(peaks,92)
  expect(readWaveformPeaks(JSON.parse(JSON.stringify(envelope)))).toEqual(envelope.peaks)
  expect(readWaveformPeaks(peaks)).toEqual(peaks)
 })
 it.each([null,{},[],[NaN],[-.1],[1.2],['.5'],{version:1,duration:92,peaks:[Infinity]}])('rejects invalid peak JSON %j',value=>expect(readWaveformPeaks(value)).toBeNull())
})
