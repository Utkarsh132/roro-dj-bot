import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLocalDriver } from './storage/local-driver'
import { __resetEnvForTests } from './env'
import { byteRange, mediaResponse } from './media-response'
import { privateMediaUrl, readMediaTicket } from './private-media'
const dirs:string[]=[]
afterEach(async()=>{for(const dir of dirs.splice(0)) await rm(dir,{recursive:true,force:true})})
async function setup() {
  __resetEnvForTests({NODE_ENV:'test', AUTH_SECRET:'synthetic-strong-media-test-key-more-than32'})
  const dir=await mkdtemp(join(tmpdir(),'roro-stream-test-')); dirs.push(dir)
  const driver=createLocalDriver({root:dir,bucket:'test',baseUrl:'http://localhost:3000'})
  const key='synthetic/audio.wav'; const bytes=Buffer.alloc(4*1024*1024)
  for(let i=0;i<bytes.length;i++) bytes[i]=i%251
  await driver.put(key,bytes,{contentType:'audio/wav'})
  return { driver,key,bytes }
}
describe('backpressured media responses',()=>{
  it.each([
    ['bytes=0-9',100,{start:0,end:9}], ['bytes=80-',100,{start:80,end:99}], ['bytes=-8',100,{start:92,end:99}],
    ['bytes=99-999',100,{start:99,end:99}], ['bytes=100-',100,'invalid'], ['bytes=8-2',100,'invalid'],
    ['bytes=0-1,5-6',100,'invalid'], ['bytes=-0',100,'invalid'], ['bytes=-1',0,'invalid'],
    ['bytes=9007199254740993-',100,'invalid'],
  ])('handles %s',(value,size,expected)=>{expect(byteRange(value as string,size as number)).toEqual(expected)})
  it('serves exact ranges/HEAD without full get and closes on cancellation',async()=>{
    const {driver,key,bytes}=await setup(); const get=vi.spyOn(driver,'get'); const open=vi.spyOn(driver,'openRead')
    const response=await mediaResponse(new Request('http://localhost/file',{headers:{Range:'bytes=100-199'}}),{driver,key,mimeType:'audio/wav'})
    expect(response.status).toBe(206); expect(response.headers.get('content-range')).toBe(`bytes 100-199/${bytes.length}`)
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes.subarray(100,200)); expect(get).not.toHaveBeenCalled()
    const head=await mediaResponse(new Request('http://localhost/file',{method:'HEAD'}),{driver,key,mimeType:'audio/wav'})
    expect(await head.text()).toBe(''); expect(open).toHaveBeenCalledTimes(1)
    const full=await mediaResponse(new Request('http://localhost/file'),{driver,key,mimeType:'audio/wav'})
    const reader=full.body!.getReader(); const first=await reader.read(); expect(first.value!.byteLength).toBeLessThanOrEqual(65536)
    await reader.cancel(); expect((await reader.read()).done).toBe(true)
  })
  it('refuses invalid ranges and respects If-Range without opening on 416',async()=>{
    const {driver,key,bytes}=await setup(); const open=vi.spyOn(driver,'openRead')
    const invalid=await mediaResponse(new Request('http://localhost/file',{headers:{Range:'bytes=9999999-'}}),{driver,key,mimeType:'audio/wav'})
    expect(invalid.status).toBe(416); expect(invalid.headers.get('content-range')).toBe(`bytes */${bytes.length}`); expect(open).not.toHaveBeenCalled()
    const response=await mediaResponse(new Request('http://localhost/file',{headers:{Range:'bytes=0-1','If-Range':'different'}}),{driver,key,mimeType:'audio/wav',sha256:'abc'})
    expect(response.status).toBe(200); expect(response.headers.get('cache-control')).toBe('private, no-store'); await response.body!.cancel()
  })
  it('cuts an in-flight private transfer when authority ends',async()=>{
    const {driver,key}=await setup(); let valid=true
    const authorize=async()=>{if(!valid) throw new Error('revoked')}
    const response=await mediaResponse(new Request('http://localhost/file'),{driver,key,mimeType:'audio/wav',authorize})
    const reader=response.body!.getReader(); await reader.read(); valid=false
    // One previously authorized chunk can already be queued; the next check fails.
    let rejected=false; for(let i=0;i<3;i++){try{await reader.read()}catch{rejected=true;break}}
    expect(rejected).toBe(true)
  })
  it('binds transfer signatures to asset and expiry, rejects edits',async()=>{
    await setup()
    const ticket={v:1 as const,assetId:'asset',userId:'user',sessionId:'session',grantId:'grant',use:1,expiresAt:Date.now()+1000}
    const raw=new URL(privateMediaUrl(ticket),'http://localhost').searchParams.get('transfer')!
    expect(readMediaTicket(raw,'asset')).toEqual(ticket)
    expect(()=>readMediaTicket(raw,'another')).toThrow(); expect(()=>readMediaTicket(raw,'asset',ticket.expiresAt)).toThrow()
    expect(()=>readMediaTicket(raw.slice(0,-4)+'abcd','asset')).toThrow()
  })
})
