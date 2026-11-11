import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@/lib/auth'
import type { DbClient } from '@/lib/db'
import type { StorageDriver } from '@/lib/storage'

const { process } = vi.hoisted(() => ({ process: vi.fn() }))
vi.mock('@/lib/audio', () => ({ processAudioUpload: process }))
import { attachTrackAudio, markTrackAudioFailed, withStoredAudioSource } from './audio-service'

const actor = { id: 'producer-one', role: 'PRODUCER', status: 'ACTIVE', staffRole: null } as SessionUser
const bytes = Buffer.from('synthetic derivative')
const digest = createHash('sha256').update(bytes).digest('hex')
const temporary: string[] = []
afterEach(async () => { process.mockReset(); await Promise.all(temporary.splice(0).map((p) => rm(p, { recursive: true, force: true }))) })

function database(failCommit = false, options: { commitAcknowledgementLost?: boolean; failureMarkUnavailable?: boolean } = {}) {
  let preview: Record<string, unknown> | null = null
  let master: Record<string, unknown> = { id: 'master', ownerId: actor.id, sha256: 'original', status: 'READY', storageBucket: 'test' }
  let track: Record<string, unknown> = { id: 'track', producerId: actor.id, status: 'DRAFT', audioVersion: 0, previewAssetId: null, masterAssetId: null }
  const client = {
    asset: {
      findFirst: vi.fn(async () => master),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => { preview = { id: 'preview', ...data }; return { id: 'preview' } }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => { Object.assign(where.id === 'preview' ? preview! : master, data); return where.id === 'preview' ? preview : master }),
      updateMany: vi.fn(async ({ where, data }: { where: { id: string; status?: string }; data: Record<string, unknown> }) => {
        if (options.failureMarkUnavailable && where.id === 'preview' && data.status === 'FAILED') throw new Error('failure readback unavailable')
        const row = where.id === 'preview' ? preview : master
        if (!row || (where.status && row.status !== where.status)) return { count: 0 }
        Object.assign(row, data); return { count: 1 }
      }),
    },
    track: {
      findFirst: vi.fn(async () => track),
      updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        if (where.audioVersion !== undefined && where.audioVersion !== track.audioVersion) return { count: 0 }
        if (where.masterAssetId !== undefined && where.masterAssetId !== track.masterAssetId) return { count: 0 }
        Object.assign(track, data); return { count: 1 }
      }),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => { if (failCommit) throw new Error('injected database failure'); Object.assign(track, data); return track }),
    },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      const before = structuredClone({ preview, master, track })
      let result: unknown
      try { result = await fn(client) } catch (error) { preview = before.preview; master = before.master; track = before.track; throw error }
      if (options.commitAcknowledgementLost) throw new Error('injected lost commit acknowledgement')
      return result
    },
  }
  return { client: client as unknown as DbClient, state: () => ({ preview, master, track }), setTrack: (data: Record<string, unknown>) => { track = { ...track, ...data } } }
}

function storage(options: { failPut?: boolean; disappear?: boolean; wrongHash?: boolean; beforePut?: () => void } = {}) {
  const objects = new Map<string, Buffer>()
  const driver: StorageDriver = {
    name: 'local', bucket: 'test',
    put: vi.fn(async (key, body) => { options.beforePut?.(); objects.set(key, Buffer.from(body)); if (options.failPut) throw new Error('injected storage failure'); return { key, bucket: 'test', byteSize: body.byteLength, sha256: options.wrongHash ? 'wrong' : digest } }),
    get: vi.fn(async (key) => objects.get(key)!),
    openRead: vi.fn(async (key) => new ReadableStream({ start(controller) { controller.enqueue(objects.get(key)!); controller.close() } })),
    delete: vi.fn(async (key) => { objects.delete(key) }),
    exists: vi.fn(async (key) => objects.has(key)),
    stat: vi.fn(async (key) => options.disappear || !objects.has(key) ? null : { key, bucket: 'test', byteSize: objects.get(key)!.byteLength, contentType: 'audio/mp4', lastModified: null }),
    signedDownloadUrl: vi.fn(async () => 'http://localhost/unused'), signedUploadUrl: vi.fn(async () => 'http://localhost/unused'),
  }
  return { driver, objects }
}

async function prepared() {
  const directory = await mkdtemp(path.join(tmpdir(), 'roro-audio-order-test-'))
  temporary.push(directory)
  const previewOutputPath = path.join(directory, 'preview.m4a')
  await writeFile(previewOutputPath, bytes)
  process.mockResolvedValue({ master: { sha256: 'original', byteSize: 12, metadata: { codec: 'pcm', sampleRate: 8000, channels: 1, bitrateBps: 128000, formatName: 'wav' } },
    preview: { sha256: digest, byteSize: bytes.byteLength, mimeType: 'audio/mp4', durationSeconds: 2, codec: 'aac', bitrateBps: 128000 },
    waveform: { version: 1, duration: 2, peaks: [0, 1] }, durationSeconds: 2,
  })
  return { trackId: 'track', masterAssetId: 'master', sourcePath: path.join(directory, 'master.wav'), previewOutputPath, previewStorageKey: 'audio-preview/producer-one/one.m4a' }
}

describe('audio derivative readiness', () => {
  it('keeps references non-ready until the stored bytes have been verified', async () => {
    const db = database()
    const stored = storage({ beforePut: () => { expect(db.state().preview?.status).toBe('PROCESSING'); expect(db.state().track.previewAssetId).toBeNull() } })
    await attachTrackAudio(actor, await prepared(), db.client, stored.driver)
    expect(db.state().preview?.status).toBe('READY')
    expect(db.state().track.previewAssetId).toBe('preview')
    expect(db.state().master.visibility).toBe('RESTRICTED')
    expect(stored.objects.size).toBe(1)
  })

  it.each([{ failPut: true }, { disappear: true }, { wrongHash: true }])('retains no ready derivative after storage failure %j', async (failure) => {
    const db = database()
    const stored = storage(failure)
    await expect(attachTrackAudio(actor, await prepared(), db.client, stored.driver)).rejects.toThrow()
    expect(db.state().preview?.status).toBe('FAILED')
    expect(db.state().track.previewAssetId).toBeNull()
    expect(db.state().master.sha256).toBe('original')
    expect(stored.objects.size).toBe(0)
  })

  it('removes only the new object on a failed final commit and allows a later retry', async () => {
    const db = database(true)
    const stored = storage()
    stored.objects.set('previous-preview', Buffer.from('preserved'))
    await expect(attachTrackAudio(actor, await prepared(), db.client, stored.driver)).rejects.toThrow('injected database failure')
    expect(db.state().preview?.status).toBe('FAILED')
    expect(db.state().track.previewAssetId).toBeNull()
    expect(stored.objects.has('previous-preview')).toBe(true)
    const retry = database()
    await attachTrackAudio(actor, await prepared(), retry.client, stored.driver)
    expect(retry.state().preview?.status).toBe('READY')
  })

  it('preserves committed READY bytes when the database commit acknowledgement is lost', async () => {
    const db = database(false, { commitAcknowledgementLost: true })
    const stored = storage()
    const input = await prepared()
    await expect(attachTrackAudio(actor, input, db.client, stored.driver)).rejects.toThrow('lost commit acknowledgement')
    expect(db.state().preview?.status).toBe('READY')
    expect(db.state().track.previewAssetId).toBe('preview')
    expect(stored.objects.get(input.previewStorageKey)).toEqual(bytes)
    expect(stored.driver.delete).not.toHaveBeenCalled()
  })

  it('preserves bytes when failure readback cannot confirm a non-ready transition', async () => {
    const db = database(true, { failureMarkUnavailable: true })
    const stored = storage()
    const input = await prepared()
    await expect(attachTrackAudio(actor, input, db.client, stored.driver)).rejects.toThrow('injected database failure')
    expect(db.state().preview?.status).toBe('PROCESSING')
    expect(stored.objects.get(input.previewStorageKey)).toEqual(bytes)
    expect(stored.driver.delete).not.toHaveBeenCalled()
  })

  it('rejects an older processing version and preserves the newer track references', async () => {
    const db = database()
    const stored = storage({ beforePut: () => db.setTrack({ audioVersion: 2, masterAssetId: 'new-master', previewAssetId: 'new-preview' }) })
    await expect(attachTrackAudio(actor, { ...await prepared(), audioVersion: 0 }, db.client, stored.driver)).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(db.state().track.masterAssetId).toBe('new-master')
    expect(db.state().track.previewAssetId).toBe('new-preview')
    expect(db.state().preview?.status).toBe('FAILED')
    expect(stored.objects.size).toBe(0)
  })

  it('keeps an already attached healthy preview when a replacement attempt fails', async () => {
    const db = database()
    db.setTrack({ masterAssetId: 'master', previewAsset: { status: 'READY' }, previewAssetId: 'old-preview' })
    await markTrackAudioFailed(actor, { trackId: 'track', masterAssetId: 'master', reason: 'Retry failed' }, db.client)
    expect(db.state().master.status).toBe('READY')
    expect(db.state().track.previewAssetId).toBe('old-preview')
  })
})

describe('bounded scratch materialization', () => {
  it('streams the exact object without calling full-buffer get', async () => {
    const stored = storage()
    stored.objects.set('audio-master/one.wav', bytes)
    let source = ''
    await withStoredAudioSource({ storageKey: 'audio-master/one.wav', byteSize: bytes.byteLength }, stored.driver, async (file) => {
      source = file; expect(await readFile(file)).toEqual(bytes)
    })
    expect(stored.driver.get).not.toHaveBeenCalled()
    await expect(readFile(source)).rejects.toThrow()
  })

  it('rejects declared/stored size disagreement before reading or decoding', async () => {
    const stored = storage()
    stored.objects.set('audio-master/one.wav', bytes)
    await expect(withStoredAudioSource({ storageKey: 'audio-master/one.wav', byteSize: 1 }, stored.driver, async () => undefined)).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' })
    expect(stored.driver.openRead).not.toHaveBeenCalled()
  })

  it('rejects a truncated stream and never runs the processing callback', async () => {
    const stored = storage()
    stored.objects.set('audio-master/one.wav', bytes)
    stored.driver.openRead = async () => new ReadableStream({ start(c) { c.enqueue(bytes.subarray(0, 2)); c.close() } })
    const work = vi.fn()
    await expect(withStoredAudioSource({ storageKey: 'audio-master/one.wav', byteSize: bytes.byteLength }, stored.driver, work)).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(work).not.toHaveBeenCalled()
  })
})
