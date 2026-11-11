import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
vi.mock('server-only',()=>({}))
import { LocalStorageDriver } from './local-driver'
import { S3StorageDriver } from './s3-driver'
import { __resetEnvForTests } from '../env'
import type { S3Client } from '@aws-sdk/client-s3'
let directory:string
beforeAll(async()=>{__resetEnvForTests({NODE_ENV:'test'});directory=await mkdtemp(path.join(tmpdir(),'roro-stream-store-'))})
afterAll(async()=>{await rm(directory,{recursive:true,force:true})})
function body(chunks:Uint8Array[]) { return new ReadableStream<Uint8Array>({start(c){for(const chunk of chunks)c.enqueue(chunk);c.close()}}) }
describe('streamed storage',()=>{
 it('stores exact bytes and SHA with bounded chunks, then reads ranges',async()=>{
  const driver=new LocalStorageDriver({root:directory,bucket:'tests'});const chunks=Array.from({length:24},(_,i)=>Buffer.alloc(65536,i))
  const result=await driver.putStream('owner/large.wav',body(chunks),{byteSize:chunks.length*65536,contentType:'audio/wav'})
  expect(result.sha256).toBe(createHash('sha256').update(Buffer.concat(chunks)).digest('hex'))
  expect((await driver.stat(result.key))?.byteSize).toBe(1572864)
  expect(Buffer.from(await new Response(await driver.openRead(result.key,{range:{start:65534,end:65538}})).arrayBuffer())).toEqual(Buffer.from([0,0,1,1,1]))
 })
 it.each([4,8])('rejects short/long size %i and leaves no partial or final file',async(size)=>{
  const driver=new LocalStorageDriver({root:directory,bucket:'tests'})
  await expect(driver.putStream(`failed/size-${size}`,body([Buffer.alloc(6)]),{byteSize:size})).rejects.toMatchObject({status:400})
  expect(await driver.exists(`failed/size-${size}`)).toBe(false)
  expect(await readdir(path.join(directory,'tests','failed'))).toEqual([])
 })
 it('cancels an idle source without leaving a stored object',async()=>{
  const driver=new LocalStorageDriver({root:directory,bucket:'tests'});const controller=new AbortController();const cancel=vi.fn()
  const pending=driver.putStream('failed/cancel',new ReadableStream({cancel}),{byteSize:100,signal:controller.signal})
  setTimeout(()=>controller.abort(),10);await expect(pending).rejects.toMatchObject({name:'AbortError'});expect(cancel).toHaveBeenCalledOnce();expect(await driver.exists('failed/cancel')).toBe(false)
 })
 it('S3 consumes backpressured source with exact ContentLength and SHA, no fullbuffer',async()=>{
  const send=vi.fn(async(command)=>{let size=0;for await(const part of command.input.Body){expect(part.byteLength).toBeLessThanOrEqual(65536);size+=part.byteLength}expect(command.input.ContentLength).toBe(size);return {}})
  const driver=new S3StorageDriver({bucket:'test',client:{send} as unknown as S3Client})
  const data=Buffer.alloc(1024*1024,7);expect((await driver.putStream('owner/test',body([data]),{byteSize:data.length})).sha256).toBe(createHash('sha256').update(data).digest('hex'))
 })
})
