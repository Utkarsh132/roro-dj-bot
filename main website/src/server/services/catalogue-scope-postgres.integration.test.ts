import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { parse } from 'dotenv'
import { Pool } from 'pg'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '@/generated/prisma'
import type { SessionUser } from '@/lib/auth'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
vi.mock('@/lib/db', async () => ({ db: {}, Prisma: (await import('@/generated/prisma')).Prisma }))
import { listTracks } from './track-service'

const optIn = process.env.RORO_CATALOGUE_PG_TEST === '1'
describe.skipIf(!optIn)('complete owner and producer-scoped catalogue pages in isolated PostgreSQL', () => {
  const schema = `roro_catalogue_audit_${randomBytes(6).toString('hex')}`
  let admin: Pool; let pool: Pool; let client: PrismaClient
  const actor = { id: 'owner-a', staffRole: null } as SessionUser
  const foreign = { id: 'owner-b', staffRole: null } as SessionUser
  beforeAll(async () => {
    const env = parse(await readFile('.env')); const connectionString = env.DATABASE_URL
    if (!connectionString) throw Error('Explicit local database required')
    const url = new URL(connectionString)
    if (url.hostname !== '127.0.0.1' || url.port !== '55434' || url.pathname !== '/roro') throw Error('Only guarded local fixture database allowed')
    admin = new Pool({ connectionString, max: 1 }); await admin.query(`CREATE SCHEMA "${schema}"`)
    const tables = ['User', 'Profile', 'Track', 'LicenceTemplate', 'TrackLicenceOption', 'SearchDocument']
    for (const table of tables) await admin.query(`CREATE TABLE "${schema}"."${table}" (LIKE public."${table}" INCLUDING ALL)`)
    const enumColumns = await admin.query<{ table: string; column: string; type: string; default_expr: string | null }>(`SELECT c.relname AS table, a.attname AS column, t.typname AS type, pg_get_expr(d.adbin,d.adrelid) AS default_expr FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_type t ON t.oid=a.atttypid LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE n.nspname='public' AND c.relname=ANY($1::text[]) AND t.typtype='e' AND a.attnum>0`, [tables])
    const created = new Set<string>()
    for (const item of enumColumns.rows) {
      if (!created.has(item.type)) {
        const values = await admin.query<{ enumlabel: string }>(`SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public' AND t.typname=$1 ORDER BY e.enumsortorder`, [item.type])
        await admin.query(`CREATE TYPE "${schema}"."${item.type}" AS ENUM (${values.rows.map(x => `'${x.enumlabel.replaceAll("'", "''")}'`).join(',')})`); created.add(item.type)
      }
      await admin.query(`ALTER TABLE "${schema}"."${item.table}" ALTER COLUMN "${item.column}" DROP DEFAULT, ALTER COLUMN "${item.column}" TYPE "${schema}"."${item.type}" USING "${item.column}"::text::"${schema}"."${item.type}"`)
      if (item.default_expr) await admin.query(`ALTER TABLE "${schema}"."${item.table}" ALTER COLUMN "${item.column}" SET DEFAULT ${item.default_expr.replace(`::"${item.type}"`, `::"${schema}"."${item.type}"`)}`)
    }
    pool = new Pool({ connectionString, max: 2, options: `-c search_path=${schema}` }); client = new PrismaClient({ adapter: new PrismaPg(pool, { schema }) })
    await client.user.createMany({ data: ['a', 'b'].map(letter => ({ id: `owner-${letter}`, email: `synthetic-${letter}@invalid`, emailNormalized: `synthetic-${letter}@invalid`, handle: `synthetic${letter}`, handleDisplay: `synthetic${letter}`, handleConfusable: `synthetic${letter}`, displayName: `Synthetic ${letter}`, passwordHash: 'synthetic-not-a-login', status: 'ACTIVE' })) })
    await client.profile.createMany({ data: ['owner-a','owner-b'].map(userId => ({ userId })) })
    await client.licenceTemplate.create({ data: { id: 'template', key: 'synthetic', name: 'Synthetic', summary: 'Local isolated test', bodyMarkdown: 'No agreement.' } })
    const rows = [
      { id: 'a-old', producerId: 'owner-a', status: 'PUBLISHED' as const, title: 'Needle old', age: 1 },
      { id: 'a-mid', producerId: 'owner-a', status: 'PUBLISHED' as const, title: 'Needle middle', age: 2 },
      { id: 'a-new', producerId: 'owner-a', status: 'PUBLISHED' as const, title: 'Needle new', age: 3 },
      { id: 'a-null', producerId: 'owner-a', status: 'DRAFT' as const, title: 'Unpriced draft', age: 4 },
      { id: 'a-secret', producerId: 'owner-a', status: 'DRAFT' as const, title: 'Needle secret', age: 5 },
      { id: 'a-sold', producerId: 'owner-a', status: 'PUBLISHED' as const, title: 'Sold exclusive', age: 6 },
      { id: 'b-new', producerId: 'owner-b', status: 'PUBLISHED' as const, title: 'Needle foreign', age: 9 },
      { id: 'b-secret', producerId: 'owner-b', status: 'DRAFT' as const, title: 'Needle foreign secret', age: 10 },
    ]
    await client.track.createMany({ data: rows.map(({ age, ...row }) => ({ ...row, slug: row.id, publishedAt: new Date(1700000000000+age*1000), createdAt: new Date(1700000000000+age*1000), ...(row.id==='a-sold'?{exclusiveSoldAt:new Date()}: {}), ...(row.id==='a-secret'?{mood:'Warm',musicalKey:'Am',hasVocals:true,isInstrumental:false,instruments:['Piano'],durationSeconds:92,bpm:120}: {}) })) })
    await client.trackLicenceOption.createMany({ data: [ ['a-old',100,'EUR',false], ['a-old',1,'USD',false], ['a-mid',200,'EUR',false], ['a-new',1000,'EUR',false], ['a-secret',50,'EUR',false], ['a-sold',5,'EUR',true], ['a-new',1000,'EUR',true], ['b-new',1,'EUR',false], ['b-secret',1,'EUR',false] ].map(([trackId,priceMinor,currency,isExclusive],i) => ({ id:`tier-${i}`,trackId:trackId as string,templateId:'template',name:`Tier ${i}`,priceMinor:priceMinor as number,currency:currency as string,isExclusive:isExclusive as boolean,isActive:true })) })
    await client.searchDocument.createMany({ data: rows.filter(r=>r.status==='PUBLISHED').map(row=>({entityId:row.id,entityType:'BEAT',title:row.title,keywords:row.title.toLowerCase(),popularity:row.producerId==='owner-b'?100:0,isPublic:true})) })
  }, 60_000)
  afterAll(async () => { await client?.$disconnect(); await pool?.end(); if (admin) { await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await admin.end() } })
  it('filters the producer before public pagination and preserves hasMore', async () => {
    const page = await listTracks(null,{producerId:'owner-a',sort:'newest',limit:2},client)
    expect(page.items.map(x=>x.id)).toEqual(['a-sold','a-new']);expect(page.hasMore).toBe(true)
    const second = await listTracks(null,{producerId:'owner-a',sort:'newest',limit:2,offset:2},client)
    expect(second.items.map(x=>x.id)).toEqual(['a-mid','a-old']);expect(second.hasMore).toBe(false)
  })
  it('sorts the complete owner catalogue by eligible currency prices before paging', async () => {
    const asc = await listTracks(actor,{producerId:'owner-a',sort:'price_asc',limit:2,filters:{currency:'EUR'}},client)
    expect(asc.items.map(x=>x.id)).toEqual(['a-secret','a-old']);expect(asc.items.map(x=>x.fromPriceMinor)).toEqual([50,100]);expect(asc.hasMore).toBe(true)
    const next = await listTracks(actor,{producerId:'owner-a',sort:'price_asc',limit:2,offset:2,filters:{currency:'EUR'}},client)
    expect(next.items.map(x=>x.id)).toEqual(['a-mid','a-new']);expect(next.hasMore).toBe(false)
    const desc = await listTracks(actor,{producerId:'owner-a',sort:'price_desc',limit:2,filters:{currency:'EUR'}},client)
    expect(desc.items.map(x=>x.id)).toEqual(['a-new','a-mid'])
  })
  it('keeps null or sold-only prices last in both directions with stable IDs', async () => {
    const asc = await listTracks(actor,{producerId:'owner-a',sort:'price_asc',limit:60},client)
    expect(asc.items.map(x=>x.id)).toEqual(['a-old','a-secret','a-mid','a-new','a-null','a-sold'])
    const desc = await listTracks(actor,{producerId:'owner-a',sort:'price_desc',limit:60},client)
    expect(desc.items.map(x=>x.id)).toEqual(['a-new','a-mid','a-secret','a-old','a-null','a-sold'])
    expect(desc.items.slice(-2).map(x=>x.fromPriceMinor)).toEqual([null,null])
  })
  it('honors owner status/title but never grants a foreign user draft visibility', async () => {
    const own = await listTracks(actor,{producerId:'owner-a',statuses:['DRAFT'],query:'secret',sort:'price_asc'},client)
    expect(own.items.map(x=>x.id)).toEqual(['a-secret'])
    const other = await listTracks(foreign,{producerId:'owner-a',statuses:['DRAFT'],sort:'price_asc'},client)
    expect(other.items.map(x=>x.id)).toEqual(['a-old','a-mid','a-new','a-sold']);expect(other.items.every(x=>x.status==='PUBLISHED')).toBe(true)
  })
  it('scopes textual candidates before unrelated producers consume the 500-document budget', async () => {
    await client.track.createMany({ data: Array.from({length:501},(_,i)=>({id:`b-noise-${i}`,slug:`b-noise-${i}`,producerId:'owner-b',title:'Needle noise',status:'PUBLISHED'})) })
    await client.searchDocument.createMany({ data: Array.from({length:501},(_,i)=>({entityId:`b-noise-${i}`,entityType:'BEAT',title:'Needle noise',keywords:'needle noise',popularity:1000,isPublic:true})) })
    const scoped = await listTracks(null,{producerId:'owner-a',query:'needle',sort:'newest',limit:2},client)
    expect(scoped.items.map(x=>x.id)).toEqual(['a-new','a-mid']);expect(scoped.hasMore).toBe(true)
  })
  it.each([
    ['mood', { moods: ['warm'] }],
    ['key', { musicalKey: 'am' }],
    ['vocal', { vocals: 'VOCAL' as const }],
    ['instrument', { instruments: ['Piano'] }],
    ['duration', { durationMinSeconds: 90, durationMaxSeconds: 100 }],
    ['price', { priceMinMinor: 45, priceMaxMinor: 60, currency: 'EUR' }],
  ])('honors accepted owner %s filters before a nonprice page', async (_name, filters) => {
    const page = await listTracks(actor, { producerId: 'owner-a', sort: 'newest', filters, limit: 60 }, client)
    expect(page.items.map(x => x.id)).toEqual(['a-secret']); expect(page.hasMore).toBe(false)
  })
  it('excludes absent/sold-only licences and honors currency/exclusive availability on owner nonprice pages', async () => {
    const available = await listTracks(actor, { producerId: 'owner-a', sort: 'newest', filters: { hasLicenceAvailable: true }, limit: 60 }, client)
    expect(available.items.map(x => x.id)).toEqual(['a-secret', 'a-new', 'a-mid', 'a-old'])
    const dollars = await listTracks(actor, { producerId: 'owner-a', sort: 'newest', filters: { currency: 'USD', hasLicenceAvailable: true } }, client)
    expect(dollars.items.map(x => x.id)).toEqual(['a-old']); expect(dollars.items[0].currency).toBe('USD'); expect(dollars.items[0].fromPriceMinor).toBe(1)
    const exclusive = await listTracks(actor, { producerId: 'owner-a', sort: 'newest', filters: { exclusiveAvailable: true } }, client)
    expect(exclusive.items.map(x => x.id)).toEqual(['a-new'])
  })
  it('retains owner status/title while refusing foreign draft matches through structured filters', async () => {
    const own = await listTracks(actor, { producerId: 'owner-a', statuses: ['DRAFT'], query: 'secret', sort: 'newest', filters: { moods: ['warm'] } }, client)
    expect(own.items.map(x => x.id)).toEqual(['a-secret'])
    const other = await listTracks(foreign, { producerId: 'owner-a', statuses: ['DRAFT'], sort: 'newest', filters: { moods: ['warm'] } }, client)
    expect(other.items).toEqual([]); expect(other.hasMore).toBe(false)
    const override = await listTracks(actor, { producerId: 'owner-a', sort: 'newest', filters: { producerId: 'owner-b', moods: ['warm'] } }, client)
    expect(override.items.map(x => x.id)).toEqual(['a-secret'])
  })

  it('keeps public nonprice availability aligned with the eligible price rules', async () => {
    const page = await listTracks(null, { producerId: 'owner-a', sort: 'newest', filters: { hasLicenceAvailable: true } }, client)
    expect(page.items.map(x => x.id)).toEqual(['a-new', 'a-mid', 'a-old'])
    expect(page.items.every(x => x.status === 'PUBLISHED')).toBe(true)
  })
  it('paginates every matching public beat beyond 500 candidates without exposing draft/deleted rows', async () => {
    const id = (i: number) => `a-boundary-${String(i).padStart(3, '0')}`
    await client.track.createMany({ data: Array.from({ length: 506 }, (_, i) => ({ id: id(i), slug: id(i), producerId: 'owner-a',
      title: 'Boundary full catalogue', status: 'PUBLISHED', publishedAt: new Date(1800000000000+i*1000),
      playCount: i, saveCount: i, trendingScore: i })) })
    await client.searchDocument.createMany({ data: Array.from({ length: 506 }, (_, i) => ({ entityId: id(i), entityType: 'BEAT',
      title: 'Boundary full catalogue', keywords: 'boundary full catalogue', popularity: i < 500 ? 1000 : 0, isPublic: true })) })
    await client.track.createMany({ data: [
      { id: 'hidden-boundary-draft', slug: 'hidden-boundary-draft', producerId: 'owner-a', title: 'Boundary private draft', status: 'DRAFT', publishedAt: new Date(1900000000000), playCount: 9999 },
      { id: 'hidden-boundary-deleted', slug: 'hidden-boundary-deleted', producerId: 'owner-a', title: 'Boundary removed', status: 'PUBLISHED', deletedAt: new Date(), publishedAt: new Date(1900000000000), playCount: 9999 },
    ] })
    await client.searchDocument.createMany({ data: ['hidden-boundary-draft', 'hidden-boundary-deleted'].map(entityId => ({ entityId, entityType: 'BEAT', title: 'Boundary stale index', keywords: 'boundary', popularity: 99999, isPublic: true })) })
    await client.trackLicenceOption.createMany({ data: [
      { id: 'boundary-tier-505', trackId: id(505), templateId: 'template', name: 'Boundary 505', priceMinor: 2, currency: 'EUR', isActive: true },
      { id: 'boundary-tier-504', trackId: id(504), templateId: 'template', name: 'Boundary 504', priceMinor: 1, currency: 'EUR', isActive: true },
      { id: 'boundary-tier-000', trackId: id(0), templateId: 'template', name: 'Boundary 000', priceMinor: 99900, currency: 'EUR', isActive: true },
      { id: 'boundary-tier-hidden', trackId: 'hidden-boundary-draft', templateId: 'template', name: 'Private cheaper tier', priceMinor: 1, currency: 'EUR', isActive: true },
    ] })
    for (const sort of ['newest', 'most_played', 'most_saved', 'trending', 'recommended'] as const) {
      const scoped = await listTracks(null, { producerId: 'owner-a', query: 'boundary', sort, limit: 2 }, client)
      expect(scoped.items.map(x => x.id)).toEqual([id(505), id(504)]); expect(scoped.hasMore).toBe(true)
    }
    const seen: string[] = []
    for (let offset = 0; offset < 506; offset += 60) {
      const page = await listTracks(null, { producerId: 'owner-a', query: 'boundary', sort: 'newest', limit: 60, offset }, client)
      seen.push(...page.items.map(x => x.id)); expect(page.hasMore).toBe(offset+60 < 506)
    }
    expect(seen).toHaveLength(506); expect(new Set(seen).size).toBe(506); expect(seen).not.toContain('hidden-boundary-draft'); expect(seen).not.toContain('hidden-boundary-deleted')
    const global = await listTracks(null, { query: 'boundary', sort: 'newest', limit: 2 }, client)
    expect(global.items.map(x => x.id)).toEqual([id(505), id(504)])
    const cheap = await listTracks(null, { query: 'boundary', sort: 'price_asc', limit: 2, filters: { currency: 'EUR' } }, client)
    expect(cheap.items.map(x => x.id)).toEqual([id(504), id(505)]); expect(cheap.items.map(x => x.fromPriceMinor)).toEqual([1, 2]); expect(cheap.hasMore).toBe(true)
    const dear = await listTracks(null, { producerId: 'owner-a', query: 'boundary', sort: 'price_desc', limit: 2, filters: { currency: 'EUR' } }, client)
    expect(dear.items.map(x => x.id)).toEqual([id(0), id(505)]); expect(dear.hasMore).toBe(true)
    const other = await listTracks(foreign, { producerId: 'owner-a', statuses: ['DRAFT'], query: 'boundary', sort: 'newest', limit: 2 }, client)
    expect(other.items.map(x => x.id)).toEqual([id(505), id(504)]); expect(other.items.every(x => x.status === 'PUBLISHED')).toBe(true)
  })

})
