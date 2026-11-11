import { beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetEnvForTests } from '@/lib/env'
import type { SessionUser } from '@/lib/auth'
const mocks = vi.hoisted(()=>({ findUnique:vi.fn(),create:vi.fn(),findMany:vi.fn(),findFirst:vi.fn(),updateMany:vi.fn() }))
vi.mock('@/lib/db',async()=>({ db:{ feedback:mocks }, Prisma:(await import('@/generated/prisma')).Prisma }))
import { canReviewFeedback, feedbackSchema, listFeedback, setFeedbackStatus, submitFeedback } from './feedback-service'
const visitor = { id:'visitor-a',staffRole:null } as SessionUser
const reviewer = { id:'reviewer',staffRole:null } as SessionUser
const input = { submissionKey:'00000000-0000-4000-8000-000000000001',category:'BUG' as const,title:'Synthetic report',description:'Synthetic description for a local test.',pagePath:'/lyrics' }
beforeEach(()=>{ vi.clearAllMocks();__resetEnvForTests({ NODE_ENV:'test',FEEDBACK_REVIEWER_USER_IDS:'reviewer' });mocks.findUnique.mockResolvedValue(null);mocks.create.mockResolvedValue({ id:'receipt' });mocks.findMany.mockResolvedValue([]);mocks.updateMany.mockResolvedValue({ count:1 }) })
describe('private product feedback',()=>{
  it('accepts the exact form payload with all optional details left blank',async()=>{
    expect(await submitFeedback(null,{ ...input,pagePath:'',steps:'',expected:'',device:'',website:'' })).toEqual({ id:'receipt',accepted:true })
    const data=mocks.create.mock.calls[0][0].data
    expect([data.pagePath,data.steps,data.expected,data.device]).toEqual([null,null,null,null])
  })
  it('allows bounded anonymous reports without accepting client identity/status',async()=>{
    expect(await submitFeedback(null,input)).toEqual({ id:'receipt',accepted:true })
    const data=mocks.create.mock.calls[0][0].data;expect(data.submitterUserId).toBeNull();expect(data.status).toBeUndefined()
    expect(()=>feedbackSchema.parse({ ...input,submitterUserId:'someone-else' })).toThrow()
    expect(()=>feedbackSchema.parse({ ...input,status:'DONE' })).toThrow()
  })
  it('records only authenticated identity and hides private feedback from guests/foreign users',async()=>{
    await submitFeedback(visitor,input);expect(mocks.create.mock.calls[0][0].data.submitterUserId).toBe(visitor.id)
    expect(canReviewFeedback(null)).toBe(false);expect(canReviewFeedback(visitor)).toBe(false)
    await expect(listFeedback(visitor,{})).rejects.toMatchObject({ status:403 });expect(mocks.findMany).not.toHaveBeenCalled()
    await expect(setFeedbackStatus(visitor,'receipt','DONE')).rejects.toMatchObject({ status:403 });expect(mocks.updateMany).not.toHaveBeenCalled()
  })
  it.each(['https://external.invalid/lyrics','//external.invalid','/lyrics?token=private','/lyrics#private','/a\\b'])('rejects unsafe or private query links %s',pagePath=>{ expect(()=>feedbackSchema.parse({ ...input,pagePath })).toThrow() })
  it('bounds payload and rejects spam trap',()=>{
    expect(()=>feedbackSchema.parse({ ...input,description:'x'.repeat(4001) })).toThrow()
    expect(()=>feedbackSchema.parse({ ...input,website:'spam' })).toThrow()
  })
  it('returns the same receipt on an exact retry, but rejects changed/cross-user replay',async()=>{
    await submitFeedback(visitor,input);const data=mocks.create.mock.calls[0][0].data
    mocks.findUnique.mockResolvedValue({ id:'receipt',submissionHash:data.submissionHash,submitterUserId:visitor.id });mocks.create.mockClear()
    expect(await submitFeedback(visitor,input)).toEqual({ id:'receipt',accepted:true });expect(mocks.create).not.toHaveBeenCalled()
    await expect(submitFeedback(null,input)).rejects.toMatchObject({ status:409 })
    await expect(submitFeedback(visitor,{ ...input,title:'Changed report' })).rejects.toMatchObject({ status:409 })
  })
  it('uses bounded stable pagination without loading submitter IDs or query secrets',async()=>{
    mocks.findMany.mockResolvedValue(Array.from({ length:21 },(_,i)=>({ id:'item'+i })))
    const page=await listFeedback(reviewer,{ status:'OPEN' });expect(page.feedback).toHaveLength(20);expect(page.nextCursor).toBe('item19')
    const query=mocks.findMany.mock.calls[0][0];expect(query.take).toBe(21);expect(query.orderBy).toEqual([{ createdAt:'desc' },{ id:'desc' }]);expect(query.select.submitterUserId).toBeUndefined()
  })
  it('allows only the designated reviewer or existing ADMIN to triage',async()=>{
    expect(canReviewFeedback(reviewer)).toBe(true);expect(canReviewFeedback({ ...visitor,staffRole:'ADMIN' })).toBe(true)
    expect(canReviewFeedback({ ...visitor,staffRole:'SUPPORT' })).toBe(false)
    expect(await setFeedbackStatus(reviewer,'receipt','PLANNED')).toEqual({ updated:true })
  })
})
