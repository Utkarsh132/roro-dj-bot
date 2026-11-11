import { createServer, type Server } from 'node:http'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/env', () => ({ getEnv: () => ({ media: { ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe' } }) }))
import { decodePcm, probeAudio, transcodePreview } from './ffmpeg'

const available = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore', timeout: 5000 }).status === 0
  && spawnSync('ffprobe', ['-version'], { stdio: 'ignore', timeout: 5000 }).status === 0
let directory: string
let listener: Server
let requests = 0
let origin: string

beforeAll(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'roro-single-file-audio-'))
  const count = 4000, audio = Buffer.alloc(44 + count * 2)
  audio.write('RIFF', 0); audio.writeUInt32LE(audio.length - 8, 4); audio.write('WAVEfmt ', 8)
  audio.writeUInt32LE(16, 16); audio.writeUInt16LE(1, 20); audio.writeUInt16LE(1, 22)
  audio.writeUInt32LE(16000, 24); audio.writeUInt32LE(32000, 28); audio.writeUInt16LE(2, 32)
  audio.writeUInt16LE(16, 34); audio.write('data', 36); audio.writeUInt32LE(count * 2, 40)
  for (let i = 0; i < count; i++) audio.writeInt16LE(Math.round(Math.sin(i * 2 * Math.PI * 440 / 16000) * 5000), 44 + i * 2)
  await writeFile(path.join(directory, 'synthetic.wav'), audio, { mode: 0o600 })
  listener = createServer((_request, response) => { requests++; response.end(audio) })
  await new Promise<void>(resolve => listener.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(listener.address() as { port: number }).port}`
})
afterAll(async () => {
  if (listener) await new Promise<void>((resolve, reject) => listener.close(error => error ? reject(error) : resolve()))
  if (directory) await rm(directory, { recursive: true, force: true })
})

it.each(['probe', 'preview', 'waveform'])('denies renamed HTTP playlists before %s without contacting the isolated listener', async operation => {
  const source = path.join(directory, 'playlist-disguised.wav')
  await writeFile(source, `#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\n${origin}/synthetic.wav\n#EXT-X-ENDLIST\n`, { mode: 0o600 })
  const before = requests
  const call = operation === 'probe' ? probeAudio(source) : operation === 'preview'
    ? transcodePreview({ sourcePath: source, outputPath: path.join(directory, 'denied.m4a') }) : decodePcm({ sourcePath: source })
  await expect(call).rejects.toMatchObject({ code: 'UNSUPPORTED_MEDIA_TYPE' })
  expect(requests).toBe(before)
})

it('denies local concat/file-reference playlists and header-spoofed network input', async () => {
  for (const [name, content] of [
    ['concat.mp3', `ffconcat version 1.0\nfile '${path.join(directory, 'synthetic.wav')}'\n`],
    ['m3u.m4a', `#EXTM3U\nfile://${path.join(directory, 'synthetic.wav')}\n`],
    ['header-spoof.wav', `ID3#EXTM3U\n${origin}/synthetic.wav\n`],
  ]) {
    const source = path.join(directory, name)
    await writeFile(source, content, { mode: 0o600 })
    await expect(probeAudio(source)).rejects.toMatchObject({ code: 'UNSUPPORTED_MEDIA_TYPE' })
  }
  expect(requests).toBe(0)
})

describe.skipIf(!available)('actual supported single-file codecs', () => {
  it.each([
    ['wav', 'pcm_s16le'], ['aiff', 'pcm_s16be'], ['mp3', 'libmp3lame'],
    ['flac', 'flac'], ['ogg', 'vorbis'], ['m4a', 'aac'],
  ])('preserves actual %s probe, preview and waveform workflow despite an opaque filename', async (extension, codec) => {
    const encoded = path.join(directory, `synthetic.${extension}`)
    if (extension !== 'wav') execFileSync('ffmpeg', ['-v', 'error', '-nostdin', '-y', '-i', path.join(directory, 'synthetic.wav'),
      '-c:a', codec, ...(codec === 'vorbis' ? ['-strict', 'experimental', '-ac', '2'] : []), encoded], { timeout: 10000 })
    const source = path.join(directory, `opaque-${extension}.bin`)
    await writeFile(source, await readFile(encoded), { mode: 0o600 })
    const metadata = await probeAudio(source)
    expect(metadata.durationSeconds).toBeGreaterThan(0)
    expect(metadata.channels).toBe(codec === 'vorbis' ? 2 : 1)
    expect(metadata.sampleRate).toBe(16000)
    const pcm = await decodePcm({ sourcePath: source, maxSeconds: 1 })
    expect(pcm.length).toBeGreaterThan(1000)
    expect(pcm.length).toBeLessThan(32000)
    const preview = path.join(directory, `preview-${extension}.m4a`)
    await transcodePreview({ sourcePath: source, outputPath: preview, maxSeconds: 1 })
    const previewMetadata = await probeAudio(preview)
    expect(previewMetadata.codec).toBe('aac')
    expect(previewMetadata.channels).toBe(2)
    expect(previewMetadata.durationSeconds).toBeGreaterThan(0)
  })
})
