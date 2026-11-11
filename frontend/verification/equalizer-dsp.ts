import { buildEqGraph, flatEqSettings, predictedEqResponse, dbToGain, sampleLevel, type EqSettings } from '../src/equalizer';
const result = document.querySelector<HTMLPreElement>('#results')!, status = document.querySelector<HTMLParagraphElement>('#status')!, button = document.querySelector<HTMLButtonElement>('#run')!;
type Check = { name: string; passed: boolean; detail: Record<string, number | boolean | string> };
const checks: Check[] = [];
function check(name: string, passed: boolean, detail: Check['detail']) { checks.push({ name, passed, detail }); if (!passed) throw new Error(name); }
async function render(settings: EqSettings, frequency = 440, amplitude = .125, volume = 1, automate?: (c: OfflineAudioContext, g: ReturnType<typeof buildEqGraph>) => Promise<void>[]) {
  const rate=48000, frames=Math.round(rate*.4), context=new OfflineAudioContext(2,frames,rate), buffer=context.createBuffer(2,frames,rate);
  for(let i=0;i<frames;i++){const value=amplitude*Math.sin(2*Math.PI*frequency*i/rate);buffer.getChannelData(0)[i]=value;buffer.getChannelData(1)[i]=-value;}
  const source=context.createBufferSource();source.buffer=buffer;const graph=buildEqGraph(context,source,settings,volume);source.start();const pending=automate?.(context,graph)??[];
  const output=await context.startRendering();await Promise.all(pending);const left=output.getChannelData(0),right=output.getChannelData(1);let square=0,maxStereoError=0,maxDelta=0,peak=0;
  for(let i=Math.floor(rate*.1);i<frames;i++){square+=left[i]*left[i];maxStereoError=Math.max(maxStereoError,Math.abs(left[i]+right[i]));peak=Math.max(peak,Math.abs(left[i]));if(i)maxDelta=Math.max(maxDelta,Math.abs(left[i]-left[i-1]));}
  const response=graph.response(), predicted=predictedEqResponse(settings,rate), maxResponseError=Math.max(...response.map((point,i)=>Math.abs(point.db-predicted[i].db)));
  const meterPeaks=[...graph.inputMeters,...graph.outputMeters].map(meter=>{const window=new Float32Array(2048);meter.getFloatTimeDomainData(window);return sampleLevel(window).peak});
  graph.dispose();return {rms:Math.sqrt(square/(frames-Math.floor(rate*.1))),maxStereoError,maxDelta,peak,maxResponseError,level:sampleLevel(left),meterPeaks};
}
button.addEventListener('click',async()=>{
  button.disabled=true;checks.length=0;status.textContent='Rendering synthetic DSP fixtures…';result.textContent='';
  try {
    const unity=await render(flatEqSettings());check('Flat unity and anti-phase stereo preserved',Math.abs(unity.rms-.125/Math.sqrt(2))<1e-5&&unity.maxStereoError<1e-7,{rms:unity.rms,stereoError:unity.maxStereoError});
    check('Stereo input/output meter taps read actual independent samples',unity.meterPeaks.every(peak=>Math.abs(peak-.125)<.001),{inputLeftPeak:unity.meterPeaks[0],inputRightPeak:unity.meterPeaks[1],outputLeftPeak:unity.meterPeaks[2],outputRightPeak:unity.meterPeaks[3]});
    for(let index=0;index<8;index++)for(const gain of[-6,6]){const s=flatEqSettings();s.bands[index].gainDb=gain;const r=await render(s,s.bands[index].frequencyHz);const measuredDb=20*Math.log10(r.rms/(.125/Math.sqrt(2)));check(`Band ${index+1}: ${gain} dB centre gain and stereo`,Math.abs(measuredDb-gain)<.08&&r.maxStereoError<1e-7&&r.maxResponseError<.004,{requestedDb:gain,measuredDb,stereoError:r.maxStereoError,nativeCurveErrorDb:r.maxResponseError});}
    const b=flatEqSettings();b.bands[2].gainDb=12;b.bands[2].q=4;b.bypassed=true;b.outputGainDb=-3;const bypass=await render(b,250,.125,.7);const expected=.125/Math.sqrt(2)*dbToGain(-3)*.7;check('Bypass keeps trim/volume and selected settings',Math.abs(bypass.rms-expected)<1e-5&&b.bands[2].gainDb===12&&b.bands[2].q===4,{rms:bypass.rms,expectedRms:expected,settingsRetained:true});
    const custom=flatEqSettings();custom.bands.forEach((band,index)=>{band.frequencyHz*=index%2?1.05:.95;band.q=.4+index*.6;band.gainDb=index%2?4:-3});const curve=await render(custom);check('Actual native filter response matches predicted full chain',curve.maxResponseError<.004,{maxErrorDb:curve.maxResponseError});
    const clipping=flatEqSettings();clipping.bands[3].gainDb=12;const clipped=await render(clipping,500,.4);check('Output overload is detected from rendered samples',clipped.peak>1&&clipped.level.clipped,{peak:clipped.peak,clipped:clipped.level.clipped});
    const rapid=await render(flatEqSettings(),440,.1,1,(c,g)=>[c.suspend(.1).then(async()=>{const n=flatEqSettings();n.bands[3].gainDb=12;g.update(n,1);await c.resume()}),c.suspend(.16).then(async()=>{const n=flatEqSettings();n.bands[3].gainDb=-12;g.update(n,1);await c.resume()}),c.suspend(.23).then(async()=>{g.update({...flatEqSettings(),bypassed:true},1);await c.resume()})]);check('Rapid changes/bypass remain finite and smooth',Number.isFinite(rapid.peak)&&rapid.peak<1&&rapid.maxDelta<.06&&rapid.maxStereoError<1e-7,{peak:rapid.peak,maxAdjacentStep:rapid.maxDelta,stereoError:rapid.maxStereoError});
    status.textContent=`PASS: ${checks.length} real Web Audio DSP checks`;result.textContent=JSON.stringify({passed:true,sample_rate_hz:48000,checks},null,2);result.dataset.result='passed';
  } catch(error){status.textContent='FAIL: offline DSP verification';result.textContent=JSON.stringify({passed:false,error:error instanceof Error?error.message:'DSP error',checks},null,2);result.dataset.result='failed';}
  finally{button.disabled=false;}
});
