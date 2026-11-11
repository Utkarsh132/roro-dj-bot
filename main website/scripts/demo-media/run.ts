/**
 * Generate the full demo media set and write the attribution manifest.
 *
 * Run: npx tsx scripts/demo-media/run.ts
 */

import { writeFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { DEMO_PEOPLE, DEMO_PRODUCERS, DEMO_SERVICES, DEMO_TRACKS } from './catalogue'
import { generateImages, writeManifest, type ManifestEntry } from './generate'
import { generateAudio, type AudioAsset } from './generate-audio'

const AUDIO_MANIFEST = path.resolve(process.cwd(), 'data/demo-audio.json')

async function main(): Promise<void> {
  const skipAudio = process.argv.includes('--skip-audio')

  console.log(`Generating imagery for ${DEMO_PEOPLE.length} people, ${DEMO_TRACKS.length} tracks…`)
  const images = await generateImages({
    avatars: DEMO_PEOPLE.map((p) => ({ slug: p.slug, name: p.displayName })),
    covers: DEMO_TRACKS.map((t) => ({ slug: t.slug })),
    banners: DEMO_PRODUCERS.map((p) => ({ slug: p.slug })),
    serviceImages: DEMO_SERVICES.slice(0, 15).map((s) => ({ slug: s.slug })),
  })
  console.log(`  ${images.length} images written`)

  let audio: AudioAsset[] = []
  if (skipAudio) {
    console.log('Skipping audio (--skip-audio)')
  } else {
    console.log(`Synthesising ${DEMO_TRACKS.length} audio previews…`)
    audio = await generateAudio(
      DEMO_TRACKS.map((t) => ({
        slug: t.slug,
        bpm: t.bpm,
        musicalKey: t.musicalKey,
        mood: t.mood,
      })),
    )
    console.log(`  ${audio.length} previews written`)

    await mkdir(path.dirname(AUDIO_MANIFEST), { recursive: true })
    await writeFile(AUDIO_MANIFEST, `${JSON.stringify(audio, null, 2)}\n`)
  }

  // Audio entries join the same manifest so one file documents every asset.
  const audioEntries: ManifestEntry[] = audio.map((asset) => ({
    id: `AUDIO_PREVIEW:${asset.filename}`,
    filename: asset.filename,
    path: asset.path,
    purpose: 'AUDIO_PREVIEW',
    variant: 'primary',
    sourceType: 'generated-local',
    generator: asset.generator,
    generatorVersion: asset.generatorVersion,
    seed: asset.slug,
    durationSeconds: asset.durationSeconds,
    byteSize: asset.byteSize,
    sha256: asset.sha256,
    licenceNote: asset.licenceNote,
    obtainedOn: '2026-08-12',
  }))

  await writeManifest([...images, ...audioEntries])

  const totalBytes = [...images, ...audioEntries].reduce((sum, a) => sum + a.byteSize, 0)
  console.log(
    `Manifest written: ${images.length + audioEntries.length} assets, ` +
      `${(totalBytes / 1024 / 1024).toFixed(1)} MB`,
  )
}

main().catch((error: unknown) => {
  console.error('Demo media generation failed:', error)
  process.exitCode = 1
})
