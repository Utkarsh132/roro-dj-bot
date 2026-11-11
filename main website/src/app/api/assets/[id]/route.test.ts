import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { privateMediaUrl } from '@/lib/private-media'
import { __resetEnvForTests } from '@/lib/env'
const mocks=vi.hoisted(()=>({auth:vi.fn(),session:vi.fn(),grant:vi.fn(),getAsset:vi.fn(),storage:vi.fn()}))
vi.mock('@/lib/auth',()=>({getAuth:mocks.auth,getWebsiteSession:mocks.session,assertCsrf:vi.fn(),requireUser:vi.fn()}))
vi.mock('@/lib/db',()=>({db:{downloadGrant:{findUnique:mocks.grant}}}))
vi.mock('@/lib/storage',()=>({getStorage:mocks.storage}))
vi.mock('@/server/services/asset-service',()=>({getAssetForViewer:mocks.getAsset}))
import { GET, HEAD } from './route'
const asset={id:'asset',ownerId:'owner',status:'READY',visibility:'PRIVATE',storageBucket:'test',storageKey:'private.wav',mimeType:'audio/wav',sha256:'a'.repeat(64),originalName:'private.wav'}
const session={user:{id:'owner'},sessionId:'owner-session'}
const driver={bucket:'test',stat:vi.fn(async()=>({byteSize:4})),openRead:vi.fn(async()=>new ReadableStream({start(c){c.enqueue(new Uint8Array([1,2,3,4]));c.close()}}))}
const context={params:Promise.resolve({id:'asset'})}
function req(path='/api/assets/asset',method='GET',range?:string) {return new NextRequest('http://localhost:3000'+path,{method,headers:range?{Range:range}:{}})}
beforeEach(()=>{vi.clearAllMocks();__resetEnvForTests({NODE_ENV:'test',AUTH_SECRET:'synthetic-at-least32-media-auth-testing-key'});mocks.auth.mockResolvedValue(session);mocks.session.mockResolvedValue({user:session.user,expiresAt:new Date(Date.now()+60000)});mocks.storage.mockReturnValue(driver);mocks.getAsset.mockResolvedValue({...asset})})
describe('current session private bytes',()=>{
  it('serves owner bytes and HEAD through streaming storage',async()=>{
    const response=await GET(req(),context);expect(response.status).toBe(200);expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([1,2,3,4]);expect(response.headers.get('cache-control')).toBe('private, no-store')
    const head=await HEAD(req(undefined,'HEAD'),context);expect(await head.text()).toBe('');expect(driver.openRead).toHaveBeenCalledOnce()
  })
  it('rejects guest, foreign viewer, nonready asset and revoked owner session before bytes',async()=>{
    mocks.auth.mockResolvedValue(null);expect((await GET(req(),context)).status).toBe(404)
    mocks.auth.mockResolvedValue({user:{id:'foreign'},sessionId:'foreign-session'});expect((await GET(req(),context)).status).toBe(404)
    mocks.auth.mockResolvedValue(session);mocks.getAsset.mockResolvedValue({...asset,status:'PROCESSING'});expect((await GET(req(),context)).status).toBe(404)
    mocks.getAsset.mockResolvedValue(asset);mocks.session.mockResolvedValue(null);expect((await GET(req(),context)).status).toBe(404);expect(driver.openRead).not.toHaveBeenCalled()
  })
  it('does not confuse restricted listing access with an unspent download',async()=>{
    mocks.auth.mockResolvedValue({user:{id:'recipient'},sessionId:'recipient-session'});mocks.getAsset.mockResolvedValue({...asset,visibility:'RESTRICTED'})
    expect((await GET(req(),context)).status).toBe(404);expect(driver.openRead).not.toHaveBeenCalled()
  })
  it('binds redeemed transfer to recipient/session, current grant and expiry, across seeks',async()=>{
    const ticket={v:1 as const,assetId:'asset',userId:'recipient',sessionId:'recipient-session',grantId:'grant',use:1,expiresAt:Date.now()+60000}
    const path=privateMediaUrl(ticket);const grant={id:'grant',assetId:'asset',userId:'recipient',revokedAt:null,expiresAt:new Date(Date.now()+60000),useCount:1,maxUses:1,asset}
    mocks.auth.mockResolvedValue({user:{id:'recipient'},sessionId:'recipient-session'});mocks.grant.mockResolvedValue(grant)
    expect((await HEAD(req(path,'HEAD','bytes=1-2'),context)).status).toBe(206)
    expect(driver.openRead).not.toHaveBeenCalled()
    mocks.auth.mockResolvedValue({user:{id:'recipient'},sessionId:'another-session'});expect((await GET(req(path),context)).status).toBe(404)
    mocks.auth.mockResolvedValue({user:{id:'recipient'},sessionId:'recipient-session'});mocks.grant.mockResolvedValue({...grant,revokedAt:new Date()});expect((await GET(req(path),context)).status).toBe(404)
    mocks.grant.mockResolvedValue({...grant,expiresAt:new Date(Date.now()-1)});expect((await GET(req(path),context)).status).toBe(404)
    expect(driver.openRead).not.toHaveBeenCalled()
  })
})
