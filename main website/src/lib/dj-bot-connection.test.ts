import { afterEach, describe, expect, it, vi } from 'vitest'
import { __resetEnvForTests } from './env'
import { djConnection } from './dj-bot-connection'
import { relayDjRequest, type DJWebsiteAccess } from './dj-bot-proxy'
const key='synthetic-staging-server-key-thirty-two-characters'
const options={NODE_ENV:'test',RORO_DJ_BRIDGE_SECRET:key,RORO_DJ_WEBSITE_ORIGINS:'https://website.staging.example.invalid',RORO_DJ_UPSTREAM_ORIGIN:'https://copilot.internal.example.invalid'}
afterEach(()=>__resetEnvForTests({NODE_ENV:'test'}))
describe('explicit protected public-domain transport',()=>{
 it('same website credentials are signed for configured HTTPS service without browser secrets',async()=>{
  __resetEnvForTests(options)
  const access:DJWebsiteAccess={authenticate:async()=>({userId:'website-user-a',sessionId:'website-session-a'}),assertCsrf:vi.fn(async()=>{}),isActive:async()=>true,secret:()=>key,connection:djConnection()}
  const upstream=vi.fn(async(url,init)=>{expect(url.origin).toBe('https://copilot.internal.example.invalid');const h=new Headers(init.headers);expect(h.get('cookie')).toBeNull();expect(h.get('authorization')).toBeNull();expect(h.has('x-roro-bridge-signature')).toBe(true);return Response.json({safe:true})})
  const request=new Request('https://website.staging.example.invalid/api/dj-bot/api/v1/chat',{method:'POST',headers:{origin:'https://website.staging.example.invalid'},body:'{}'})
  const response=await relayDjRequest(request,['api','v1','chat'],upstream,access)
  expect(response.status).toBe(200);expect(await response.json()).toEqual({safe:true});expect(access.assertCsrf).toHaveBeenCalledOnce()
  const foreign=new Request('https://foreign.example.invalid/api/dj-bot/health')
  expect((await relayDjRequest(foreign,['health'],upstream,access)).status).toBe(403)
 })
 it.each(['https://*.example.invalid','http://public.example.invalid','https://example.invalid/path','https://u:p@example.invalid'])('rejects unsafe origins %s',origin=>{
  expect(()=>__resetEnvForTests({...options,RORO_DJ_WEBSITE_ORIGINS:origin})).toThrow()
 })
 it.each(['http://public.example.invalid','https://u:p@example.invalid','https://example.invalid/api','https://example.invalid?target=evil'])('rejects unsafe upstream %s',upstream=>{
  expect(()=>__resetEnvForTests({...options,RORO_DJ_UPSTREAM_ORIGIN:upstream})).toThrow()
 })
})
