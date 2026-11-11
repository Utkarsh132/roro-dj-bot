import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

// `server-only` throws by design outside a React Server Component graph. The
// modules under test are server modules; the marker carries no behaviour.
vi.mock('server-only', () => ({}))

import { AppError } from '../errors'
import { __resetEnvForTests } from '../env'
import { getStorage, resetStorageForTests, storageKeyFor } from './index'
import { createLocalDriver, verifyLocalStorageSignature } from './local-driver'
import { assertSafeStorageKey, sanitiseFilename } from './types'

const BUCKET = 'roro-test'

function expectAppError(fn: () => unknown, code: string) {
  try {
    fn()
  } catch (error) {
    expect(error).toBeInstanceOf(AppError)
    expect((error as AppError).code).toBe(code)
    return
  }
  throw new Error('expected the call to throw')
}

describe('sanitiseFilename', () => {
  it('rejects path traversal, absolute paths and NUL bytes', () => {
    for (const hostile of [
      '../../etc/passwd',
      '..\\..\\windows\\system32\\config.sys',
      'a/../../../b.png',
      '/etc/passwd',
      '\\\\server\\share\\x.png',
      'C:\\Windows\\win.ini',
      'evil\u0000.png',
    ]) {
      expectAppError(() => sanitiseFilename(hostile), 'BAD_REQUEST')
    }
  })

  it('rejects traversal hidden behind a compatibility-normalised separator', () => {
    // U+FF0E FULL WIDTH FULL STOP folds to "." under NFKC.
    expectAppError(() => sanitiseFilename('\uFF0E\uFF0E/secret.png'), 'BAD_REQUEST')
  })

  it('keeps a recognisable, safe name for honest uploads', () => {
    expect(sanitiseFilename('My Master Take 1.WAV')).toBe('My-Master-Take-1.wav')
    expect(sanitiseFilename('drums (final) [v2].mp3')).toBe('drums-final-v2.mp3')
    expect(sanitiseFilename('.hidden')).toBe('hidden')
    expect(sanitiseFilename('')).toBe('file')
    expect(sanitiseFilename(null)).toBe('file')
    expect(sanitiseFilename('***')).toBe('file')
    expect(sanitiseFilename(`${'a'.repeat(400)}.png`)).toBe(`${'a'.repeat(80)}.png`)
  })
})

describe('assertSafeStorageKey', () => {
  it('rejects anything that could escape the bucket', () => {
    for (const hostile of [
      '',
      '/absolute/key.png',
      'a/../../b.png',
      'a/./b.png',
      'a//b.png',
      'a\\b.png',
      'a/b\u0000.png',
      'a/ b.png',
      '-leading-dash/b.png',
      `${'a'.repeat(513)}`,
    ]) {
      expectAppError(() => assertSafeStorageKey(hostile), 'BAD_REQUEST')
    }
  })

  it('accepts a key produced by storageKeyFor', () => {
    expect(() => assertSafeStorageKey(storageKeyFor('AUDIO_MASTER', 'ckuser0001', 'take.wav'))).not.toThrow()
  })
})

describe('storageKeyFor', () => {
  it('refuses a client filename that attempts traversal', () => {
    expectAppError(() => storageKeyFor('DELIVERABLE', 'ckuser0001', '../../../etc/passwd'), 'BAD_REQUEST')
    expectAppError(() => storageKeyFor('DELIVERABLE', 'ckuser0001', '/etc/shadow'), 'BAD_REQUEST')
    expectAppError(() => storageKeyFor('DELIVERABLE', 'ckuser0001', 'x\u0000.png'), 'BAD_REQUEST')
  })

  it('refuses an owner id that is not an opaque identifier', () => {
    expectAppError(() => storageKeyFor('AVATAR', '../other-user', 'a.png'), 'BAD_REQUEST')
    expectAppError(() => storageKeyFor('AVATAR', '', 'a.png'), 'BAD_REQUEST')
  })

  it('scopes by purpose and owner and keeps the sanitised filename', () => {
    const key = storageKeyFor('AUDIO_MASTER', 'ckuser0001', 'Final Mix.wav')
    expect(key).toMatch(/^audio-master\/ckuser0001\/\d{4}\/\d{2}\/[A-Za-z0-9][\w-]*-Final-Mix\.wav$/)
  })

  it('is collision-free and non-guessable for identical inputs', () => {
    const keys = new Set(
      Array.from({ length: 200 }, () => storageKeyFor('TRACK_ARTWORK', 'ckuser0001', 'cover.png')),
    )
    expect(keys.size).toBe(200)
    // The random component must dominate the key, not the predictable prefix.
    const [sample] = keys
    const unique = sample.split('/').pop() as string
    expect(unique.length).toBeGreaterThan(24)
  })
})

describe('local driver', () => {
  let root: string

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'roro-storage-'))
    __resetEnvForTests({
      NODE_ENV: 'test',
      AUTH_SECRET: 'test-secret-value-for-automated-tests-only',
      APP_URL: 'http://localhost:3000',
      STORAGE_DRIVER: 'local',
      STORAGE_BUCKET: BUCKET,
      LOCAL_STORAGE_DIR: root,
    })
    resetStorageForTests()
  })

  afterAll(async () => {
    resetStorageForTests()
    __resetEnvForTests()
    await rm(root, { recursive: true, force: true })
  })

  it('is selected by env.storage.driver', () => {
    expect(getStorage().name).toBe('local')
    expect(getStorage().bucket).toBe(BUCKET)
  })

  it('round-trips bytes unchanged', async () => {
    const driver = createLocalDriver()
    const key = storageKeyFor('PROJECT_FILE', 'ckuser0001', 'stems.zip')
    const payload = Buffer.from([0x00, 0x01, 0xff, 0xfe, 0x7f, 0x80, ...Buffer.from('roro', 'utf8')])

    const put = await driver.put(key, payload, { contentType: 'application/zip' })
    expect(put.byteSize).toBe(payload.byteLength)
    expect(put.sha256).toMatch(/^[0-9a-f]{64}$/)

    const read = await driver.get(key)
    expect(Buffer.compare(read, payload)).toBe(0)

    expect(await driver.exists(key)).toBe(true)
    const stat = await driver.stat(key)
    expect(stat?.byteSize).toBe(payload.byteLength)
    expect(stat?.contentType).toBe('application/zip')

    // Bytes land under the bucket root, never outside it.
    const onDisk = await readFile(path.join(root, BUCKET, key))
    expect(Buffer.compare(onDisk, payload)).toBe(0)

    await driver.delete(key)
    expect(await driver.exists(key)).toBe(false)
    expect(await driver.stat(key)).toBeNull()
  })

  it('reports a missing object as not found rather than an empty buffer', async () => {
    const driver = createLocalDriver()
    await expect(driver.get('audio-master/ckuser0001/2026/01/missing.wav')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
  })

  it('refuses to read or write outside the bucket root', async () => {
    const driver = createLocalDriver()
    await expect(driver.get('../../../../etc/passwd')).rejects.toBeInstanceOf(AppError)
    await expect(driver.put('../escape.txt', Buffer.from('x'))).rejects.toBeInstanceOf(AppError)
    await expect(driver.stat('/etc/passwd')).rejects.toBeInstanceOf(AppError)
  })

  it('signs download URLs that expire and cannot be tampered with', async () => {
    const driver = createLocalDriver()
    const key = storageKeyFor('DELIVERABLE', 'ckuser0001', 'final.wav')
    await driver.put(key, Buffer.from('audio'), { contentType: 'audio/wav' })

    const url = new URL(await driver.signedDownloadUrl(key, { expiresInSeconds: 60 }))
    const expires = Number(url.searchParams.get('expires'))
    const signature = url.searchParams.get('signature') as string

    expect(url.pathname).toBe('/api/storage/download')
    expect(
      verifyLocalStorageSignature({ operation: 'download', bucket: BUCKET, key, expiresAt: expires, signature }),
    ).toBe(true)

    // A different key, an upload signature, a tampered expiry or an elapsed
    // deadline must all fail closed.
    expect(
      verifyLocalStorageSignature({
        operation: 'download',
        bucket: BUCKET,
        key: 'deliverable/ckuser0002/2026/01/other.wav',
        expiresAt: expires,
        signature,
      }),
    ).toBe(false)
    expect(
      verifyLocalStorageSignature({ operation: 'upload', bucket: BUCKET, key, expiresAt: expires, signature }),
    ).toBe(false)
    expect(
      verifyLocalStorageSignature({ operation: 'download', bucket: BUCKET, key, expiresAt: expires + 3600, signature }),
    ).toBe(false)
    expect(
      verifyLocalStorageSignature({
        operation: 'download',
        bucket: BUCKET,
        key,
        expiresAt: expires,
        signature,
        now: new Date((expires + 1) * 1000),
      }),
    ).toBe(false)
  })

  it('clamps signed URL lifetimes so a link is never effectively permanent', async () => {
    const driver = createLocalDriver()
    const key = storageKeyFor('LICENCE_PDF', 'ckuser0001', 'licence.pdf')
    const url = new URL(await driver.signedDownloadUrl(key, { expiresInSeconds: 60 * 60 * 24 * 365 }))
    const ttl = Number(url.searchParams.get('expires')) - Math.floor(Date.now() / 1000)
    expect(ttl).toBeLessThanOrEqual(60 * 60)
  })
})
