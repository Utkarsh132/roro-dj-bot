import { beforeEach, describe, expect, it, vi } from 'vitest'
const mocks=vi.hoisted(()=>({ eval:vi.fn(), getRedis:vi.fn() }))
vi.mock('./redis',()=>({getRedis:mocks.getRedis}))
vi.mock('./auth',()=>({getAuth:vi.fn(async()=>null)}))
import { __resetEnvForTests } from './env'
import { checkRateLimit, RATE_LIMIT_SCRIPT, __resetRateLimitsForTests } from './rate-limit'
import { rateAddress } from './rate-limit-identity'
const base={AUTH_SECRET:'test-secret-with-at-least-thirty-two-characters',DATABASE_URL:'postgresql://local/local',PAYMENT_WEBHOOK_SECRET:'test-webhook-secret'}
beforeEach(()=>{vi.clearAllMocks();__resetRateLimitsForTests();__resetEnvForTests({...base,NODE_ENV:'development',REDIS_URL:'redis://127.0.0.1:56380'});mocks.getRedis.mockReturnValue({eval:mocks.eval})})
describe('coordinated rate protection',()=>{
 it('uses one atomic counter/expiry script and responds with remaining budget',async()=>{
  mocks.eval.mockResolvedValue([2,899500]);const result=await checkRateLimit('auth:login','client')
  expect(mocks.eval).toHaveBeenCalledWith(RATE_LIMIT_SCRIPT,1,'ratelimit:auth:login:client',900000)
  expect(result).toMatchObject({allowed:true,remaining:8,retryAfterSeconds:900})
 })
 it('fails closed during a configured Redis outage, without memory fallback',async()=>{
  mocks.eval.mockRejectedValue(new Error('synthetic outage'));await expect(checkRateLimit('auth:login','client')).rejects.toMatchObject({status:503,code:'DEPENDENCY_UNAVAILABLE'})
 })
 it('allows explicit single-process development without Redis, refuses production',async()=>{
  __resetEnvForTests({...base,NODE_ENV:'development'});mocks.getRedis.mockReturnValue(null)
  expect((await checkRateLimit('auth:login','client')).allowed).toBe(true)
  __resetEnvForTests({...base,NODE_ENV:'production',APP_ENV:'demo'});await expect(checkRateLimit('auth:login','client')).rejects.toMatchObject({status:503})
 })
 it('production identity ignores user-agent and client forwarded headers',()=>{
  for (const agent of ['one','two']) expect(rateAddress(new Headers({'user-agent':agent,'x-forwarded-for':'192.0.2.1','x-real-ip':'192.0.2.2'}),true)).toBe('unverified-client')
  expect(rateAddress(new Headers({'x-roro-client-ip':'192.0.2.3','x-forwarded-for':'192.0.2.9'}),true)).toBe('192.0.2.3')
  expect(rateAddress(new Headers({'x-roro-client-ip':'spoof,another'}),true)).toBe('unverified-client')
 })
})

it('waits for a cold Redis connection without queueing a command, then clears listeners',async()=>{
 const {EventEmitter}=await import('node:events');const redis=new EventEmitter() as InstanceType<typeof EventEmitter>&{status:string;eval:typeof mocks.eval}
 redis.status='connecting';redis.eval=mocks.eval;mocks.eval.mockResolvedValue([1,900000]);mocks.getRedis.mockReturnValue(redis)
 const result=checkRateLimit('auth:login','cold');expect(mocks.eval).not.toHaveBeenCalled();redis.status='ready';redis.emit('ready')
 expect((await result).allowed).toBe(true);expect(redis.listenerCount('ready')).toBe(0);expect(redis.listenerCount('end')).toBe(0)
})
