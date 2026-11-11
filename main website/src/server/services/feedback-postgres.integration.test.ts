import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { parse } from 'dotenv'
import { Pool } from 'pg'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '@/generated/prisma'
import type { SessionUser } from '@/lib/auth'
import { __resetEnvForTests } from '@/lib/env'
import { afterAll,beforeAll,describe,expect,it,vi } from 'vitest'
vi.mock('@/lib/db',async()=>({ db:{},Prisma:(await import('@/generated/prisma')).Prisma }))
import { listFeedback,submitFeedback,setFeedbackStatus } from './feedback-service'

describe.skipIf(process.env.RORO_FEEDBACK_PG_TEST!=='1')('actual isolated private feedback persistence',()=>{
  const schema='roro_feedback_'+randomBytes(6).toString('hex');let admin:Pool;let pool:Pool;let client:PrismaClient
  const reviewer={ id:'reviewer',staffRole:null } as SessionUser;const owner={ id:'owner-a',staffRole:null } as SessionUser
  const foreign={ id:'owner-b',staffRole:null } as SessionUser
  const key=()=>crypto.randomUUID();const body=(submissionKey=key())=>({ submissionKey,category:'BUG' as const,title:'Synthetic feedback',description:'A synthetic private report for verification.',pagePath:'/lyrics' })
  beforeAll(async()=>{
    const env=parse(await readFile('.env'));const url=new URL(env.DATABASE_URL)
    if(url.hostname!=='127.0.0.1'||url.port!=='55434'||url.pathname!=='/roro')throw Error('Verified local fixture DB required')
    admin=new Pool({ connectionString:env.DATABASE_URL,max:1 });await admin.query(`CREATE SCHEMA "${schema}"`)
    await admin.query(`CREATE TYPE "${schema}"."FeedbackCategory" AS ENUM ('BUG','IDEA','NEW_PAGE','USABILITY','OTHER')`)
    await admin.query(`CREATE TYPE "${schema}"."FeedbackStatus" AS ENUM ('OPEN','IN_REVIEW','PLANNED','DONE','DECLINED')`)
    await admin.query(`CREATE TABLE "${schema}"."Feedback" (LIKE public."Feedback" INCLUDING ALL)`)
    await admin.query(`ALTER TABLE "${schema}"."Feedback" ALTER COLUMN category TYPE "${schema}"."FeedbackCategory" USING category::text::"${schema}"."FeedbackCategory", ALTER COLUMN status DROP DEFAULT, ALTER COLUMN status TYPE "${schema}"."FeedbackStatus" USING status::text::"${schema}"."FeedbackStatus", ALTER COLUMN status SET DEFAULT 'OPEN'::"${schema}"."FeedbackStatus"`)
    pool=new Pool({ connectionString:env.DATABASE_URL,max:2,options:`-c search_path=${schema},public` });client=new PrismaClient({ adapter:new PrismaPg(pool,{ schema }) })
    __resetEnvForTests({ NODE_ENV:'test',FEEDBACK_REVIEWER_USER_IDS:'reviewer' })
  },30_000)
  afterAll(async()=>{ if(client)await client.$disconnect();if(pool)await pool.end();if(admin){await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);await admin.end()} })
  it('parallel exact retries create one private receipt and cannot impersonate another submitter',async()=>{
    const input=body();const results=await Promise.all(Array.from({ length:8 },()=>submitFeedback(owner,input,client)))
    expect(new Set(results.map(x=>x.id)).size).toBe(1);expect(await client.feedback.count()).toBe(1)
    const saved=await client.feedback.findFirst();expect(saved?.submitterUserId).toBe(owner.id);expect(saved?.status).toBe('OPEN')
    await expect(submitFeedback(foreign,input,client)).rejects.toMatchObject({ status:409 })
    await expect(listFeedback(foreign,{},client)).rejects.toMatchObject({ status:403 })
  })
  it('lost receipt followed by an edit conflicts until an explicit new reference is used',async()=>{
    const input=body();await submitFeedback(null,input,client)
    expect((await submitFeedback(null,input,client)).accepted).toBe(true)
    await expect(submitFeedback(null,{ ...input,title:'Edited synthetic feedback' },client)).rejects.toMatchObject({ status:409 })
    expect((await submitFeedback(null,{ ...input,submissionKey:key(),title:'Edited synthetic feedback' },client)).accepted).toBe(true)
  })
  it('reviewer status and category filters paginate all eligible records once',async()=>{
    for(let i=0;i<24;i++)await submitFeedback(owner,{ ...body(),category:'IDEA',title:'Synthetic idea '+i },client)
    const first=await listFeedback(reviewer,{ category:'IDEA' },client);const second=await listFeedback(reviewer,{ category:'IDEA',cursor:first.nextCursor! },client)
    expect(first.feedback).toHaveLength(20);expect(second.feedback).toHaveLength(4);expect(new Set([...first.feedback,...second.feedback].map(x=>x.id)).size).toBe(24)
    const id=first.feedback[0].id;await setFeedbackStatus(reviewer,id,'PLANNED',client)
    expect((await listFeedback(reviewer,{ status:'PLANNED' },client)).feedback.map(x=>x.id)).toContain(id)
    await expect(setFeedbackStatus(foreign,id,'DONE',client)).rejects.toMatchObject({ status:403 })
    expect((await client.feedback.findUnique({ where:{ id } }))?.status).toBe('PLANNED')
  })
})
