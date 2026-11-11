import { describe, expect, it, vi } from 'vitest'
import type { DbClient } from '@/lib/db'
import type { SessionUser } from '@/lib/auth'
vi.mock('@/lib/db', async () => ({ db: {}, Prisma: (await import('@/generated/prisma')).Prisma }))
import { buildTrackWhere, cataloguePageQuery, pricePageQuery, search } from './search-service'
import { listTracks } from './track-service'

function row(id: string, owner = 'owner-a') {
  return { id, slug: id, title: id, status: 'PUBLISHED', bpm: null, musicalKey: null, genre: null, mood: null,
    instruments: [], durationSeconds: null, isInstrumental: true, hasVocals: false, artworkAssetId: null,
    playCount: 0, saveCount: 0, exclusiveSoldAt: null, producer: { id: owner, handle: owner, displayName: owner, profile: null },
    licenceOptions: [{ priceMinor: 100, currency: 'EUR', isExclusive: false }] }
}
describe('catalogue authority, scope and parameterized pagination', () => {
  it('applies public producer scope to a nonprice query before the requested page', async () => {
    const findMany = vi.fn().mockResolvedValue([row('a'), row('b')])
    const client = { track: { findMany } } as unknown as DbClient
    const result = await listTracks(null, { producerId: 'owner-a', sort: 'newest', limit: 1, offset: 5 }, client)
    expect(findMany.mock.calls[0][0]).toMatchObject({ where: { producerId: 'owner-a', status: 'PUBLISHED' }, take: 2, skip: 5 })
    expect(result.items.map(x => x.id)).toEqual(['a']); expect(result.hasMore).toBe(true)
  })
  it('keeps producer and price operands bound, never interpolated SQL', () => {
    const value = "owner' OR 1=1 --"
    const sql = pricePageQuery({ producerId: value, currency: 'EUR' }, [], 'price_asc', 3, 7)
    expect(sql.text).not.toContain(value); expect(sql.values).toContain(value)
    expect(sql.text).toContain(`t.status = 'PUBLISHED'`); expect(sql.text).toContain('NULLS LAST')
    expect(sql.values.slice(-2)).toEqual([3, 7])
  })
  it('refuses to turn a foreign requested draft status into an owner price query', async () => {
    const raw = vi.fn().mockResolvedValue([{ id: 'a' }]); const findMany = vi.fn().mockResolvedValue([row('a')])
    await listTracks({ id: 'owner-b', staffRole: null } as SessionUser,
      { producerId: 'owner-a', statuses: ['DRAFT'], sort: 'price_asc' }, { $queryRaw: raw, track: { findMany } } as unknown as DbClient)
    expect(raw.mock.calls[0][0].text).toContain(`t.status = 'PUBLISHED'`)
    expect(raw.mock.calls[0][0].values).not.toContain('DRAFT')
    expect(findMany.mock.calls[0][0].where).toMatchObject({ status: 'PUBLISHED', producerId: 'owner-a' })
  })
  it('hydrates authorized owner price IDs in database order, with eligible currency metadata', async () => {
    const raw = vi.fn().mockResolvedValue([{ id: 'cheap' }, { id: 'dear' }, { id: 'next' }])
    const cheap = row('cheap'); cheap.licenceOptions.unshift({ priceMinor: 1, currency: 'USD', isExclusive: false })
    const findMany = vi.fn().mockResolvedValue([row('dear'), row('next'), cheap])
    const result = await listTracks({ id: 'owner-a', staffRole: null } as SessionUser,
      { producerId: 'owner-a', statuses: ['DRAFT'], sort: 'price_asc', query: 'literal%title', limit: 2, filters: { currency: 'EUR' } },
      { $queryRaw: raw, track: { findMany } } as unknown as DbClient)
    expect(result.items.map(x => x.id)).toEqual(['cheap', 'dear']); expect(result.items[0].fromPriceMinor).toBe(100)
    expect(result.items[0].currency).toBe('EUR'); expect(result.hasMore).toBe(true)
    expect(raw.mock.calls[0][0].values).toContain('DRAFT'); expect(raw.mock.calls[0][0].values).toContain('literal%title')
    expect(findMany.mock.calls[0][0].where).toMatchObject({ producerId: 'owner-a', status: { in: ['DRAFT'] } })
  })
  it('applies the existing moderator exception explicitly, with the selected producer still bounded', async () => {
    const raw = vi.fn().mockResolvedValue([]); const findMany = vi.fn().mockResolvedValue([])
    await listTracks({ id: 'staff', staffRole: 'MODERATOR' } as SessionUser,
      { producerId: 'owner-a', statuses: ['DRAFT'], sort: 'price_desc' }, { $queryRaw: raw, track: { findMany } } as unknown as DbClient)
    expect(raw.mock.calls[0][0].values).toContain('owner-a'); expect(raw.mock.calls[0][0].values).toContain('DRAFT')
    expect(raw.mock.calls[0][0].text).not.toContain(`t.status = 'PUBLISHED'`)
  })
  it('paginates complete textual beat matches in SQL and keeps the public hydration predicate', async () => {
    const raw = vi.fn().mockResolvedValue([{ id: 'a' }]); const findMany = vi.fn().mockResolvedValue([row('a')])
    const result = await search('needle', { types: ['BEAT'], filters: { producerId: 'owner-a' } },
      { $queryRaw: raw, track: { findMany } } as unknown as DbClient)
    expect(raw.mock.calls[0][0].values).toContain('owner-a'); expect(raw.mock.calls[0][0].values).toContain('needle')
    expect(raw.mock.calls[0][0].values.slice(-2)).toEqual([25, 0])
    expect(raw.mock.calls[0][0].values).not.toContain(500)
    expect(findMany.mock.calls[0][0].where).toMatchObject({ status: 'PUBLISHED', producerId: 'owner-a', id: { in: ['a'] } })
    expect(result.hits.map(x => x.id)).toEqual(['a'])
  })
  it.each([
    ['newest', 't."publishedAt" DESC'], ['most_played', 't."playCount" DESC'],
    ['most_saved', 't."saveCount" DESC'], ['trending', 't."trendingScore" DESC'],
  ] as const)('uses fixed %s clauses while keeping text operands bound', (sort, order) => {
    const term = "needle' OR 1=1 --"
    const sql = cataloguePageQuery({}, [term], sort, 3, 2)
    expect(sql.text).toContain(order); expect(sql.text).not.toContain(term); expect(sql.values).toContain(term.toLowerCase())
    expect(sql.text).toContain(`t.status = 'PUBLISHED'`); expect(sql.values.slice(-2)).toEqual([3, 2])
  })
  it('retains authoritative owner/title/status while applying all structured filters', () => {
    const where = buildTrackWhere({ producerId: 'foreign', moods: ['warm'], musicalKey: 'Am', vocals: 'VOCAL',
      durationMinSeconds: 90, durationMaxSeconds: 100, priceMinMinor: 45, currency: 'EUR', hasLicenceAvailable: true }, null,
    { producerId: 'owner-a', statuses: ['DRAFT'], titleQuery: 'secret' })
    expect(where).toMatchObject({ producerId: 'owner-a', status: { in: ['DRAFT'] },
      title: { contains: 'secret', mode: 'insensitive' }, musicalKey: { equals: 'Am', mode: 'insensitive' },
      hasVocals: true, durationSeconds: { gte: 90, lte: 100 } })
    expect(where.AND).toEqual(expect.arrayContaining([
      { OR: [{ mood: { equals: 'warm', mode: 'insensitive' } }] },
      { OR: [
        { exclusiveSoldAt: null, licenceOptions: { some: { isActive: true, priceMinor: { gte: 45 }, currency: 'EUR' } } },
        { licenceOptions: { some: { isActive: true, priceMinor: { gte: 45 }, currency: 'EUR', isExclusive: false } } },
      ] },
    ]))
  })
  it('keeps the unscoped shared predicate public when no internal authority is supplied', () => {
    const where = buildTrackWhere({ producerId: 'owner-a', moods: ['warm'] }, null)
    expect(where).toMatchObject({ status: 'PUBLISHED', producerId: 'owner-a', deletedAt: null })
  })
})
