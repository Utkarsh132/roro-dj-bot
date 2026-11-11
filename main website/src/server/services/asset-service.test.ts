import sharp from 'sharp'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

// `server-only` throws by design outside a React Server Component graph. The
// module under test is server code; the marker carries no behaviour.
vi.mock('server-only', () => ({}))

import type { Asset, AssetStatus, AssetVisibility, DownloadGrant } from '../../generated/prisma'
import type { SessionUser } from '../../lib/auth'
import { sha256Base64Url } from '../../lib/crypto'
import type { DbClient } from '../../lib/db'
import { AppError } from '../../lib/errors'
import { resetStorageForTests, type StorageDriver } from '../../lib/storage'
import {
  DEFAULT_GRANT_TTL_SECONDS,
  MAX_GRANT_TTL_SECONDS,
  MAX_GRANT_USES,
  createAsset,
  deleteAsset,
  getAssetForViewer,
  issueDownloadGrant,
  issueSystemDownloadGrant,
  publicAssetUrl,
  redeemDownloadGrant,
  revokeDownloadGrant,
  uploadAsset,
} from './asset-service'

/**
 * These are pure authorization and grant-lifecycle tests, so the Prisma client
 * is a small in-memory stand-in rather than a database. The one behaviour it
 * models deliberately is Postgres' re-evaluation of an `UPDATE ... WHERE`
 * predicate after taking the row lock — that is what makes the use counter safe
 * against a concurrent redemption, and a fake that ignored it would make the
 * race test meaningless.
 */

// ---------------------------------------------------------------------------
// Actors and rows
// ---------------------------------------------------------------------------

function user(id: string): SessionUser {
  return {
    id,
    email: `${id}@example.test`,
    emailVerifiedAt: new Date(),
    handle: id,
    handleDisplay: id,
    displayName: id,
    role: 'PRODUCER',
    staffRole: null,
    status: 'ACTIVE',
  }
}

const owner = user('user-owner')
const buyer = user('user-buyer')
const stranger = user('user-stranger')
const recipientSession = { userId: buyer.id, sessionId: 'session-buyer', sessionExpiresAt: new Date(Date.now() + 86400000) }

let assetSeq = 0

function makeAsset(overrides: Partial<Asset> = {}): Asset {
  assetSeq += 1
  const id = overrides.id ?? `asset-${assetSeq}`
  return {
    id,
    ownerId: owner.id,
    purpose: 'AUDIO_MASTER',
    visibility: 'PRIVATE',
    status: 'READY',
    storageKey: `audio-master/${owner.id}/2026/08/abc-${id}.wav`,
    storageBucket: 'roro-test',
    mimeType: 'audio/wav',
    byteSize: 4096,
    sha256: 'a'.repeat(64),
    originalName: 'master.wav',
    width: null,
    height: null,
    durationSeconds: null,
    sourceType: null,
    sourceUrl: null,
    sourceAuthor: null,
    licenceNote: null,
    processingError: null,
    metadata: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  }
}

// ---------------------------------------------------------------------------
// In-memory Prisma stand-in
// ---------------------------------------------------------------------------

interface AccessLogRow {
  assetId: string
  userId: string | null
  action: string
  reason: string | null
}

interface AssetBranch {
  visibility?: AssetVisibility
  status?: AssetStatus
  ownerId?: string
  downloadGrants?: { some: { userId: string; revokedAt: null; expiresAt: { gt: Date } } }
}

interface AssetWhere extends AssetBranch {
  id?: string | { in: string[] }
  OR?: AssetBranch[]
  metadata?: { path: string[]; equals: unknown }
}

interface GrantWhere {
  id?: string
  tokenHash?: string
  revokedAt?: null
  expiresAt?: { gt: Date }
  useCount?: { lt: number }
  OR?: Array<{ userId?: string; asset?: { ownerId: string } }>
}

interface FakeState {
  assets: Asset[]
  grants: DownloadGrant[]
  logs: AccessLogRow[]
}

/** Yield to the microtask queue so two callers can genuinely interleave. */
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

function createFakeDb(state: FakeState) {
  let grantSeq = 0

  const grantMatches = (grant: DownloadGrant, where: GrantWhere): boolean => {
    if (where.id !== undefined && grant.id !== where.id) return false
    if (where.tokenHash !== undefined && grant.tokenHash !== where.tokenHash) return false
    if (where.revokedAt === null && grant.revokedAt !== null) return false
    if (where.expiresAt && !(grant.expiresAt.getTime() > where.expiresAt.gt.getTime())) return false
    if (where.useCount && !(grant.useCount < where.useCount.lt)) return false
    if (where.OR) {
      const asset = state.assets.find((row) => row.id === grant.assetId)
      const ok = where.OR.some(
        (branch) =>
          (branch.userId !== undefined && branch.userId === grant.userId) ||
          (branch.asset !== undefined && asset?.ownerId === branch.asset.ownerId),
      )
      if (!ok) return false
    }
    return true
  }

  const branchMatches = (asset: Asset, branch: AssetBranch): boolean => {
    if (branch.visibility !== undefined && asset.visibility !== branch.visibility) return false
    if (branch.status !== undefined && asset.status !== branch.status) return false
    if (branch.ownerId !== undefined && asset.ownerId !== branch.ownerId) return false
    if (branch.downloadGrants) {
      const { userId, expiresAt } = branch.downloadGrants.some
      const hasGrant = state.grants.some(
        (grant) =>
          grant.assetId === asset.id &&
          grant.userId === userId &&
          grant.revokedAt === null &&
          grant.expiresAt.getTime() > expiresAt.gt.getTime(),
      )
      if (!hasGrant) return false
    }
    return true
  }

  const assetMatches = (asset: Asset, where: AssetWhere): boolean => {
    if (typeof where.id === 'string' && asset.id !== where.id) return false
    if (where.id && typeof where.id === 'object' && !where.id.in.includes(asset.id)) return false
    if (!branchMatches(asset, where)) return false
    if (where.OR && !where.OR.some((branch) => branchMatches(asset, branch))) return false
    if (where.metadata) {
      const metadata = asset.metadata as Record<string, unknown> | null
      const [key] = where.metadata.path
      if (!metadata || metadata[key] !== where.metadata.equals) return false
    }
    return true
  }

  const client = {
    asset: {
      findFirst: async ({ where }: { where: AssetWhere }) => {
        await tick()
        return state.assets.find((asset) => assetMatches(asset, where)) ?? null
      },
      findUnique: async ({ where }: { where: AssetWhere }) => {
        await tick()
        return state.assets.find((asset) => assetMatches(asset, where)) ?? null
      },
      findMany: async ({ where }: { where: AssetWhere }) => {
        await tick()
        return state.assets.filter((asset) => assetMatches(asset, where))
      },
      create: async ({ data }: { data: Partial<Asset> }) => {
        await tick()
        const asset = makeAsset(data)
        state.assets.push(asset)
        return { ...asset }
      },
      deleteMany: async ({ where }: { where: AssetWhere }) => {
        await tick()
        const doomed = state.assets.filter((asset) => assetMatches(asset, where))
        state.assets = state.assets.filter((asset) => !doomed.includes(asset))
        return { count: doomed.length }
      },
    },
    downloadGrant: {
      create: async ({ data }: { data: Omit<DownloadGrant, 'id' | 'useCount' | 'createdAt' | 'revokedAt'> }) => {
        await tick()
        grantSeq += 1
        const grant: DownloadGrant = {
          id: `grant-${grantSeq}`,
          useCount: 0,
          revokedAt: null,
          createdAt: new Date(),
          ...data,
        }
        state.grants.push(grant)
        return { ...grant }
      },
      findUnique: async ({ where, include }: { where: GrantWhere; include?: { asset?: boolean } }) => {
        await tick()
        const grant = state.grants.find((row) => grantMatches(row, where))
        if (!grant) return null
        // A copy, so the service cannot observe a concurrent mutation through
        // the row it already read — exactly like a real snapshot.
        const copy = { ...grant }
        if (!include?.asset) return copy
        return { ...copy, asset: state.assets.find((row) => row.id === grant.assetId) }
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: GrantWhere
        data: { useCount?: { increment: number }; revokedAt?: Date }
      }) => {
        await tick()
        let count = 0
        for (const grant of state.grants) {
          // The predicate is checked against the live row at write time, which
          // is what Postgres does once it holds the lock.
          if (!grantMatches(grant, where)) continue
          if (data.useCount) grant.useCount += data.useCount.increment
          if (data.revokedAt) grant.revokedAt = data.revokedAt
          count += 1
        }
        return { count }
      },
    },
    assetAccessLog: {
      create: async ({ data }: { data: AccessLogRow }) => {
        await tick()
        state.logs.push(data)
        return data
      },
    },
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn(client),
  }

  return client as unknown as DbClient
}

interface FakeStorage {
  driver: StorageDriver
  puts: Array<{ key: string; body: Buffer; contentType?: string; cacheControl?: string }>
  deleted: string[]
}

function createFakeStorage(): FakeStorage {
  const puts: FakeStorage['puts'] = []
  const deleted: string[] = []
  const driver: StorageDriver = {
    openRead: async () => new ReadableStream(),
    name: 'local' as const,
    bucket: 'roro-test',
    put: async (key, body, options) => {
      const bytes = Buffer.isBuffer(body) ? body : Buffer.from(body)
      puts.push({ key, body: bytes, contentType: options?.contentType, cacheControl: options?.cacheControl })
      return { key, bucket: 'roro-test', byteSize: bytes.byteLength, sha256: '0'.repeat(64) }
    },
    get: async () => Buffer.alloc(0),
    delete: async (key) => {
      deleted.push(key)
    },
    exists: async () => true,
    stat: async () => null,
    signedDownloadUrl: async (key, options) =>
      `https://signed.example/${key}?ttl=${options?.expiresInSeconds ?? 'default'}`,
    signedUploadUrl: async (key) => `https://signed.example/${key}?upload=1`,
  }
  return { driver, puts, deleted }
}

let state: FakeState
let fakeDb: DbClient
let storage: FakeStorage

beforeEach(() => {
  state = { assets: [], grants: [], logs: [] }
  fakeDb = createFakeDb(state)
  storage = createFakeStorage()
  resetStorageForTests(storage.driver)
})

afterAll(() => {
  resetStorageForTests(undefined)
})

async function expectAppError(promise: Promise<unknown>, code: string): Promise<AppError> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(AppError)
    expect((error as AppError).code).toBe(code)
    return error as AppError
  }
  throw new Error('expected the call to reject')
}

function seed(overrides: Partial<Asset> = {}): Asset {
  const asset = makeAsset(overrides)
  state.assets.push(asset)
  return asset
}

// ---------------------------------------------------------------------------

describe('createAsset', () => {
  it('reserves a non-guessable key scoped to the owner and purpose', async () => {
    const created = await createAsset(
      owner,
      {
        purpose: 'AUDIO_MASTER',
        visibility: 'RESTRICTED',
        mimeType: 'audio/wav',
        byteSize: 2048,
        sha256: 'b'.repeat(64),
        originalName: 'My Master (final).wav',
      },
      fakeDb,
    )

    expect(created.storageKey).toMatch(/^audio-master\/user-owner\//)
    expect(created.storageKey).toContain('My-Master-final.wav')
    expect(created.asset.status).toBe('UPLOADING')
    expect(created.asset.storageBucket).toBe('roro-test')
  })

  it('refuses to publish the kinds of file that must never be public', async () => {
    for (const purpose of ['AUDIO_MASTER', 'DELIVERABLE', 'DISPUTE_EVIDENCE'] as const) {
      await expectAppError(
        createAsset(
          owner,
          { purpose, visibility: 'PUBLIC', mimeType: 'audio/wav', byteSize: 1, sha256: 'c'.repeat(64) },
          fakeDb,
        ),
        'BAD_REQUEST',
      )
    }
  })

  it('rejects a bogus checksum, size or media type', async () => {
    const base = { purpose: 'AUDIO_MASTER', visibility: 'PRIVATE', mimeType: 'audio/wav', byteSize: 10 } as const
    await expectAppError(createAsset(owner, { ...base, sha256: 'nope' }, fakeDb), 'BAD_REQUEST')
    await expectAppError(createAsset(owner, { ...base, sha256: 'd'.repeat(64), byteSize: 0 }, fakeDb), 'BAD_REQUEST')
    await expectAppError(
      createAsset(owner, { ...base, sha256: 'd'.repeat(64), mimeType: 'audio/wav\r\nX-Evil: 1' }, fakeDb),
      'UNSUPPORTED_MEDIA_TYPE',
    )
  })
})

describe('uploadAsset', () => {
  it('stores processed renditions and never the original bytes', async () => {
    const original = await sharp({ create: { width: 900, height: 900, channels: 3, background: '#204080' } })
      .withExif({ IFD0: { Copyright: 'Roro-Test-Camera' } })
      .jpeg()
      .toBuffer()

    const uploaded = await uploadAsset(
      owner,
      { buffer: original, filename: 'holiday photo.jpg', purpose: 'AVATAR', visibility: 'PUBLIC' },
      fakeDb,
    )

    expect(uploaded.asset.mimeType).toBe('image/webp')
    expect(uploaded.asset.status).toBe('READY')
    expect(uploaded.variants).toHaveLength(3)
    expect(uploaded.variants.map((variant) => variant.mimeType)).toEqual([
      'image/jpeg',
      'image/webp',
      'image/jpeg',
    ])
    for (const variant of uploaded.variants) {
      expect((variant.metadata as { derivedFromAssetId?: string }).derivedFromAssetId).toBe(uploaded.asset.id)
    }

    expect(storage.puts).toHaveLength(4)
    expect(storage.puts[0].cacheControl).toMatch(/^public,/)
    for (const put of storage.puts) {
      expect(put.body.equals(original)).toBe(false)
      expect(put.body.includes(Buffer.from('Roro-Test-Camera'))).toBe(false)
    }
  })

  it('preserves committed image renditions after a lost transaction acknowledgement', async () => {
    const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#fff' } }).png().toBuffer()
    const uncertain = { ...fakeDb, $transaction: async <T>(fn: (tx: DbClient) => Promise<T>) => {
      await fn(fakeDb) // Rows are committed; the acknowledgement is lost.
      throw new Error('synthetic commit acknowledgement loss')
    } } as unknown as DbClient
    await expect(uploadAsset(owner, { buffer: png, purpose: 'AVATAR', visibility: 'PUBLIC' }, uncertain)).rejects.toThrow('commit acknowledgement loss')
    expect(state.assets.length).toBeGreaterThan(1)
    expect(state.assets.every(asset => asset.status === 'READY')).toBe(true)
    expect(storage.deleted).toEqual([])
    expect(state.assets.map(asset => asset.storageKey).sort()).toEqual(storage.puts.map(put => put.key).sort())
  })

  it('retains possible orphan bytes when database finalization cannot establish its outcome', async () => {
    const uncertain = { ...fakeDb, $transaction: async () => { throw new Error('synthetic database unavailable') } } as unknown as DbClient
    await expect(uploadAsset(owner, { buffer: Buffer.from('synthetic opaque file'), purpose: 'PROJECT_FILE', visibility: 'PRIVATE' }, uncertain)).rejects.toThrow('database unavailable')
    expect(state.assets).toEqual([])
    expect(storage.puts).toHaveLength(1)
    expect(storage.deleted).toEqual([])
  })

  it('cleans every attempted storage write before finalization and preserves preexisting assets', async () => {
    const prior = seed()
    const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#fff' } }).png().toBuffer()
    const put = storage.driver.put.bind(storage.driver)
    let writes = 0
    storage.driver.put = async (...args) => {
      const result = await put(...args)
      if (++writes === 2) throw new Error('synthetic second PUT acknowledgement failure')
      return result
    }
    await expect(uploadAsset(owner, { buffer: png, purpose: 'AVATAR', visibility: 'PUBLIC' }, fakeDb)).rejects.toThrow('second PUT acknowledgement failure')
    expect(state.assets).toEqual([prior])
    expect(storage.deleted.sort()).toEqual(storage.puts.map(put => put.key).sort())
    expect(storage.deleted).not.toContain(prior.storageKey)
  })

  it('keeps private uploads out of every cache', async () => {
    const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#fff' } })
      .png()
      .toBuffer()
    await uploadAsset(owner, { buffer: png, purpose: 'POST_IMAGE', visibility: 'PRIVATE' }, fakeDb)
    expect(storage.puts.every((put) => put.cacheControl === 'private, no-store')).toBe(true)
  })

  it('records stock-media attribution alongside the file', async () => {
    const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#fff' } })
      .png()
      .toBuffer()

    const uploaded = await uploadAsset(
      owner,
      {
        buffer: png,
        purpose: 'TRACK_ARTWORK',
        visibility: 'PUBLIC',
        source: {
          sourceType: 'stock',
          sourceUrl: 'https://example.org/photo/1',
          sourceAuthor: 'A Photographer',
          licenceNote: 'CC0',
        },
      },
      fakeDb,
    )

    expect(uploaded.asset.sourceType).toBe('stock')
    expect(uploaded.asset.sourceAuthor).toBe('A Photographer')
    expect(uploaded.asset.licenceNote).toBe('CC0')
    // The attribution travels onto the derived renditions too, so a thumbnail
    // shown on its own still carries its credit.
    expect(uploaded.variants[0].sourceUrl).toBe('https://example.org/photo/1')
  })

  it('refuses an attribution link that is not a web address', async () => {
    const png = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#fff' } })
      .png()
      .toBuffer()
    await expectAppError(
      uploadAsset(
        owner,
        {
          buffer: png,
          purpose: 'TRACK_ARTWORK',
          visibility: 'PUBLIC',
          source: { sourceUrl: 'javascript:alert(document.cookie)' },
        },
        fakeDb,
      ),
      'BAD_REQUEST',
    )
    expect(state.assets).toHaveLength(0)
  })

  it('refuses SVG whatever the purpose, and writes nothing', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><script/></svg>')
    await expectAppError(
      uploadAsset(owner, { buffer: svg, purpose: 'POST_IMAGE', visibility: 'PUBLIC' }, fakeDb),
      'UNSUPPORTED_MEDIA_TYPE',
    )
    await expectAppError(
      uploadAsset(
        owner,
        { buffer: svg, purpose: 'MESSAGE_ATTACHMENT', visibility: 'PRIVATE', mimeType: 'text/plain' },
        fakeDb,
      ),
      'UNSUPPORTED_MEDIA_TYPE',
    )
    expect(storage.puts).toHaveLength(0)
    expect(state.assets).toHaveLength(0)
  })

  it('takes the media type from the bytes, not from the client', async () => {
    const png = await sharp({ create: { width: 16, height: 16, channels: 3, background: '#fff' } })
      .png()
      .toBuffer()
    const uploaded = await uploadAsset(
      owner,
      {
        buffer: png,
        purpose: 'MESSAGE_ATTACHMENT',
        visibility: 'PRIVATE',
        mimeType: 'application/x-msdownload',
        filename: 'invoice.pdf',
      },
      fakeDb,
    )
    expect(uploaded.asset.mimeType).toBe('image/png')
    expect(uploaded.variants).toHaveLength(0)
  })
})

describe('deleteAsset', () => {
  it('removes the asset, its renditions and their bytes', async () => {
    const png = await sharp({ create: { width: 300, height: 300, channels: 3, background: '#fff' } })
      .png()
      .toBuffer()
    const uploaded = await uploadAsset(
      owner,
      { buffer: png, purpose: 'TRACK_ARTWORK', visibility: 'PUBLIC' },
      fakeDb,
    )

    const result = await deleteAsset(owner, uploaded.asset.id, fakeDb)

    expect(result.assetIds).toHaveLength(4)
    expect(state.assets).toHaveLength(0)
    expect(storage.deleted).toHaveLength(4)
  })

  it('cannot be used on someone else’s asset', async () => {
    const asset = seed({ visibility: 'PUBLIC', purpose: 'TRACK_ARTWORK' })
    await expectAppError(deleteAsset(stranger, asset.id, fakeDb), 'NOT_FOUND')
    expect(state.assets).toHaveLength(1)
  })

  it('will not destroy a contractual document', async () => {
    const asset = seed({ purpose: 'LICENCE_PDF' })
    await expectAppError(deleteAsset(owner, asset.id, fakeDb), 'PRECONDITION_FAILED')
    expect(state.assets).toHaveLength(1)
  })
})

describe('getAssetForViewer', () => {
  it('serves a public asset to anyone, signed in or not', async () => {
    const asset = seed({ visibility: 'PUBLIC', purpose: 'TRACK_ARTWORK' })
    expect((await getAssetForViewer(null, asset.id, fakeDb)).id).toBe(asset.id)
    expect((await getAssetForViewer(stranger, asset.id, fakeDb)).id).toBe(asset.id)
  })

  it('hides a public asset that is not READY yet', async () => {
    const asset = seed({ visibility: 'PUBLIC', status: 'PROCESSING' })
    await expectAppError(getAssetForViewer(null, asset.id, fakeDb), 'NOT_FOUND')
  })

  it('requires a session for an AUTHENTICATED asset', async () => {
    const asset = seed({ visibility: 'AUTHENTICATED' })
    await expectAppError(getAssetForViewer(null, asset.id, fakeDb), 'NOT_FOUND')
    expect((await getAssetForViewer(stranger, asset.id, fakeDb)).id).toBe(asset.id)
  })

  it('gives a PRIVATE asset to its owner only', async () => {
    const asset = seed({ visibility: 'PRIVATE' })
    expect((await getAssetForViewer(owner, asset.id, fakeDb)).id).toBe(asset.id)
    await expectAppError(getAssetForViewer(stranger, asset.id, fakeDb), 'NOT_FOUND')
  })

  it('answers 404, not 403, so a private asset’s existence stays private', async () => {
    const asset = seed({ visibility: 'PRIVATE' })
    const error = await expectAppError(getAssetForViewer(stranger, asset.id, fakeDb), 'NOT_FOUND')
    expect(error.status).toBe(404)
    expect(error.message).not.toMatch(/permission|forbidden|owner/i)
  })

  it('opens a RESTRICTED asset to a holder of a live grant, and to nobody else', async () => {
    const asset = seed({ visibility: 'RESTRICTED' })
    await expectAppError(getAssetForViewer(buyer, asset.id, fakeDb), 'NOT_FOUND')

    await issueDownloadGrant(owner, { assetId: asset.id, userId: buyer.id, reason: 'Licence RO-1' }, fakeDb)

    expect((await getAssetForViewer(buyer, asset.id, fakeDb)).id).toBe(asset.id)
    await expectAppError(getAssetForViewer(stranger, asset.id, fakeDb), 'NOT_FOUND')
  })

  it('closes a RESTRICTED asset again once the grant expires or is revoked', async () => {
    const asset = seed({ visibility: 'RESTRICTED' })
    await issueDownloadGrant(owner, { assetId: asset.id, userId: buyer.id, reason: 'Licence RO-2' }, fakeDb)

    state.grants[0].expiresAt = new Date(Date.now() - 1_000)
    await expectAppError(getAssetForViewer(buyer, asset.id, fakeDb), 'NOT_FOUND')

    state.grants[0].expiresAt = new Date(Date.now() + 60_000)
    state.grants[0].revokedAt = new Date()
    await expectAppError(getAssetForViewer(buyer, asset.id, fakeDb), 'NOT_FOUND')
  })

  it('still shows the owner an asset that has been quarantined', async () => {
    const asset = seed({ visibility: 'PUBLIC', status: 'QUARANTINED' })
    expect((await getAssetForViewer(owner, asset.id, fakeDb)).id).toBe(asset.id)
    await expectAppError(getAssetForViewer(stranger, asset.id, fakeDb), 'NOT_FOUND')
  })

  it('treats a missing id as a miss rather than an error', async () => {
    await expectAppError(getAssetForViewer(owner, '', fakeDb), 'NOT_FOUND')
    await expectAppError(getAssetForViewer(owner, 'no-such-asset', fakeDb), 'NOT_FOUND')
  })
})

describe('issueDownloadGrant', () => {
  it('stores only the token hash and returns the raw token once', async () => {
    const asset = seed()
    const issued = await issueDownloadGrant(owner, { assetId: asset.id, reason: 'Owner download' }, fakeDb)

    expect(issued.token.length).toBeGreaterThan(20)
    expect(state.grants).toHaveLength(1)
    expect(state.grants[0].tokenHash).toBe(sha256Base64Url(issued.token))
    expect(JSON.stringify(state.grants[0])).not.toContain(issued.token)
  })

  it('records the issue in the access log', async () => {
    const asset = seed()
    await issueDownloadGrant(owner, { assetId: asset.id, reason: 'Owner download' }, fakeDb)
    expect(state.logs).toEqual([
      { assetId: asset.id, userId: owner.id, action: 'GRANT_ISSUED', reason: 'Owner download' },
    ])
  })

  it('clamps the lifetime and the use count', async () => {
    const asset = seed()
    const long = await issueDownloadGrant(
      owner,
      { assetId: asset.id, reason: 'x', ttlSeconds: 10 * MAX_GRANT_TTL_SECONDS, maxUses: 10_000 },
      fakeDb,
    )
    expect(long.grant.maxUses).toBe(MAX_GRANT_USES)
    expect(long.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(MAX_GRANT_TTL_SECONDS * 1000)

    const short = await issueDownloadGrant(owner, { assetId: asset.id, reason: 'x', ttlSeconds: 1, maxUses: 0 }, fakeDb)
    expect(short.grant.maxUses).toBe(1)
    expect(short.expiresAt.getTime()).toBeGreaterThan(Date.now())
  })

  it('defaults to a bounded lifetime rather than an open-ended one', async () => {
    const asset = seed()
    const issued = await issueDownloadGrant(owner, { assetId: asset.id, reason: 'x' }, fakeDb)
    expect(issued.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(DEFAULT_GRANT_TTL_SECONDS * 1000)
  })

  it('refuses to grant access the actor does not have', async () => {
    const asset = seed({ visibility: 'PRIVATE' })
    await expectAppError(issueDownloadGrant(stranger, { assetId: asset.id, reason: 'x' }, fakeDb), 'NOT_FOUND')
    expect(state.grants).toHaveLength(0)
  })

  it('refuses to grant someone else access to a file the actor does not own', async () => {
    const asset = seed({ visibility: 'PUBLIC', purpose: 'TRACK_ARTWORK' })
    // The actor can read this asset, which is not the same as being allowed to
    // hand out download links for it.
    await expectAppError(
      issueDownloadGrant(stranger, { assetId: asset.id, userId: buyer.id, reason: 'x' }, fakeDb),
      'NOT_FOUND',
    )
  })

  it('requires a reason, because every use is logged against it', async () => {
    const asset = seed()
    await expectAppError(issueDownloadGrant(owner, { assetId: asset.id, reason: '   ' }, fakeDb), 'BAD_REQUEST')
  })

  it('will not hand out a link to a file that is not ready', async () => {
    const asset = seed({ status: 'PROCESSING' })
    await expectAppError(
      issueDownloadGrant(owner, { assetId: asset.id, reason: 'too early' }, fakeDb),
      'PRECONDITION_FAILED',
    )
  })

  it('lets an entitlement flow issue to a buyer who has no prior access', async () => {
    const asset = seed({ visibility: 'RESTRICTED' })
    const issued = await issueSystemDownloadGrant(
      { assetId: asset.id, userId: buyer.id, reason: 'Licence RO-9', licenceId: 'lic-1' },
      fakeDb,
    )
    expect(issued.grant.userId).toBe(buyer.id)
    expect(issued.grant.licenceId).toBe('lic-1')
  })
})

describe('redeemDownloadGrant', () => {
  async function grantFor(overrides: Partial<Asset> = {}) {
    const asset = seed({ visibility: 'RESTRICTED', ...overrides })
    const issued = await issueDownloadGrant(
      owner,
      { assetId: asset.id, userId: buyer.id, reason: 'Licence RO-3', maxUses: 2 },
      fakeDb,
    )
    state.logs.length = 0
    return { asset, issued }
  }

  it('returns a short-lived signed URL and spends one use', async () => {
    const { asset, issued } = await grantFor()

    const result = await redeemDownloadGrant(issued.token, recipientSession, fakeDb)

    expect(result.url).toContain(`/api/assets/${asset.id}?transfer=`)
    expect(result.url).not.toContain(asset.storageKey)
    expect(result.expiresInSeconds).toBeLessThanOrEqual(3_600)
    expect(result.remainingUses).toBe(1)
    expect(state.grants[0].useCount).toBe(1)
    expect(state.logs).toEqual([
      { assetId: asset.id, userId: buyer.id, action: 'DOWNLOAD', reason: 'Licence RO-3' },
    ])
  })

  it('refuses another recipient before spending a use', async () => {
    const { issued } = await grantFor()
    await expectAppError(redeemDownloadGrant(issued.token, { ...recipientSession, userId: stranger.id }, fakeDb), 'NOT_FOUND')
    expect(state.grants[0].useCount).toBe(0)
    expect(state.logs).toHaveLength(0)
  })

  it('prevents a restricted recipient cloning their bounded entitlement', async () => {
    const { asset } = await grantFor()
    await expectAppError(issueDownloadGrant(buyer, { assetId: asset.id, reason: 'clone' }, fakeDb), 'NOT_FOUND')
    expect(state.grants).toHaveLength(1)
  })

  it('rejects an unknown or malformed token without saying why', async () => {
    await grantFor()
    const error = await expectAppError(redeemDownloadGrant('n'.repeat(43), recipientSession, fakeDb), 'NOT_FOUND')
    expect(error.message).not.toMatch(/expired|revoked|used/i)
    await expectAppError(redeemDownloadGrant('short', recipientSession, fakeDb), 'NOT_FOUND')
    await expectAppError(redeemDownloadGrant('', recipientSession, fakeDb), 'NOT_FOUND')
  })

  it('refuses an expired grant and spends nothing', async () => {
    const { issued } = await grantFor()
    state.grants[0].expiresAt = new Date(Date.now() - 1)

    const error = await expectAppError(redeemDownloadGrant(issued.token, recipientSession, fakeDb), 'GONE')
    expect(error.message).toMatch(/expired/i)
    expect(state.grants[0].useCount).toBe(0)
    expect(state.logs).toHaveLength(0)
  })

  it('refuses a revoked grant even though it has not expired', async () => {
    const { issued } = await grantFor()
    await revokeDownloadGrant(owner, issued.grant.id, fakeDb)

    const error = await expectAppError(redeemDownloadGrant(issued.token, recipientSession, fakeDb), 'GONE')
    expect(error.message).toMatch(/revoked/i)
    expect(state.grants[0].useCount).toBe(0)
  })

  it('refuses once the use count is spent', async () => {
    const { issued } = await grantFor()

    await redeemDownloadGrant(issued.token, recipientSession, fakeDb)
    await redeemDownloadGrant(issued.token, recipientSession, fakeDb)
    const error = await expectAppError(redeemDownloadGrant(issued.token, recipientSession, fakeDb), 'GONE')

    expect(error.message).toMatch(/maximum/i)
    expect(state.grants[0].useCount).toBe(2)
    expect(state.logs).toHaveLength(2)
  })

  it('cannot be pushed past maxUses by two redemptions racing', async () => {
    const asset = seed({ visibility: 'RESTRICTED' })
    const issued = await issueDownloadGrant(
      owner,
      { assetId: asset.id, userId: buyer.id, reason: 'Licence RO-4', maxUses: 1 },
      fakeDb,
    )
    state.logs.length = 0

    const results = await Promise.allSettled([
      redeemDownloadGrant(issued.token, recipientSession, fakeDb),
      redeemDownloadGrant(issued.token, recipientSession, fakeDb),
    ])

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.find((result) => result.status === 'rejected')
    expect((rejected as PromiseRejectedResult).reason).toBeInstanceOf(AppError)
    expect(((rejected as PromiseRejectedResult).reason as AppError).code).toBe('GONE')
    expect(state.grants[0].useCount).toBe(1)
    // One download, one log line: the audit trail cannot overcount either.
    expect(state.logs).toHaveLength(1)
  })

  it('refuses a grant whose asset stopped being available', async () => {
    const { asset, issued } = await grantFor()
    state.assets.find((row) => row.id === asset.id)!.status = 'QUARANTINED'
    await expectAppError(redeemDownloadGrant(issued.token, recipientSession, fakeDb), 'GONE')
    expect(state.grants[0].useCount).toBe(0)
  })
})

describe('revokeDownloadGrant', () => {
  it('can be pulled by the recipient or the asset owner, and by nobody else', async () => {
    const asset = seed({ visibility: 'RESTRICTED' })
    const first = await issueDownloadGrant(owner, { assetId: asset.id, userId: buyer.id, reason: 'a' }, fakeDb)
    const second = await issueDownloadGrant(owner, { assetId: asset.id, userId: buyer.id, reason: 'b' }, fakeDb)

    await expectAppError(revokeDownloadGrant(stranger, first.grant.id, fakeDb), 'NOT_FOUND')
    await revokeDownloadGrant(buyer, first.grant.id, fakeDb)
    await revokeDownloadGrant(owner, second.grant.id, fakeDb)

    expect(state.grants.every((grant) => grant.revokedAt !== null)).toBe(true)
  })
})

describe('publicAssetUrl', () => {
  it('signs a URL for a public, ready asset', async () => {
    const asset = makeAsset({ visibility: 'PUBLIC', purpose: 'TRACK_ARTWORK' })
    await expect(publicAssetUrl(asset)).resolves.toContain(asset.storageKey)
  })

  it('refuses to treat a private asset as public', async () => {
    await expectAppError(publicAssetUrl(makeAsset({ visibility: 'PRIVATE' })), 'BAD_REQUEST')
    await expectAppError(publicAssetUrl(makeAsset({ visibility: 'PUBLIC', status: 'PROCESSING' })), 'BAD_REQUEST')
  })
})
