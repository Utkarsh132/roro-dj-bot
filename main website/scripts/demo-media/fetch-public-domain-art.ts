/**
 * Fetch real, public-domain artwork for the demo environment.
 *
 * Source: the Art Institute of Chicago's open API. Every image taken here is
 * flagged `is_public_domain` by the museum itself, made by a real artist, and
 * free of copyright — which is the only kind of found imagery a rights-
 * documentation platform has any business shipping.
 *
 * Attribution is recorded per asset even though public-domain work does not
 * legally require it: artist, title, date, the museum's object page and the
 * licence are written into data/demo-media-attribution.json. Crediting the
 * maker is the point of this product.
 *
 * Run: npx tsx scripts/demo-media/fetch-public-domain-art.ts
 */

import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'

const API = 'https://api.artic.edu/api/v1/artworks/search'
const IIIF = 'https://www.artic.edu/iiif/2'
const OUTPUT_DIR = path.resolve(process.cwd(), 'public/demo-media/art')
const MANIFEST = path.resolve(process.cwd(), 'data/demo-media-attribution.json')

/**
 * Searches chosen for a dark, graphic, after-hours feel. Each maps to a slot in
 * the product so the art is placed deliberately rather than sprinkled.
 */
const QUERIES: { key: string; q: string; count: number }[] = [
  { key: 'night', q: 'night', count: 8 },
  { key: 'city', q: 'city street rain', count: 7 },
  { key: 'colour', q: 'colour light', count: 7 },
  { key: 'modern', q: 'abstract modern', count: 6 },
  { key: 'interior', q: 'interior lamp evening', count: 6 },
]

interface ArticRecord {
  id: number
  title: string | null
  artist_title: string | null
  date_display: string | null
  image_id: string | null
  is_public_domain: boolean
  medium_display: string | null
  artwork_type_title?: string | null
}

interface ArtAsset {
  id: string
  filename: string
  path: string
  purpose: string
  variant: string
  sourceType: 'public-domain-museum'
  sourceUrl: string
  sourceAuthor: string
  sourceTitle: string
  sourceDate: string | null
  medium: string | null
  institution: string
  licenceNote: string
  width: number
  height: number
  byteSize: number
  sha256: string
  obtainedOn: string
}

const OBTAINED_ON = new Date().toISOString().slice(0, 10)

async function search(query: string, limit: number): Promise<ArticRecord[]> {
  // Restricted to paintings. Without this the search matches catalogue prose
  // like "Bowl with Abstract Geometric Rendering" and returns photographs of
  // artefacts on white studio backgrounds — useless as artwork on a dark page.
  const url =
    `${API}?q=${encodeURIComponent(query)}` +
    `&query%5Bbool%5D%5Bmust%5D%5B0%5D%5Bterm%5D%5Bis_public_domain%5D=true` +
    `&query%5Bbool%5D%5Bmust%5D%5B1%5D%5Bterm%5D%5Bartwork_type_title.keyword%5D=Painting` +
    `&fields=id,title,artist_title,date_display,image_id,is_public_domain,medium_display,artwork_type_title` +
    `&limit=${limit * 2}`

  const response = await fetch(url, {
    headers: { 'AIC-User-Agent': 'Roro demo media (contact: demo@roro.example)' },
  })
  if (!response.ok) throw new Error(`Search failed: ${response.status}`)

  const body = (await response.json()) as { data?: ArticRecord[] }
  return (body.data ?? [])
    // Belt and braces: the flag is checked again rather than trusted from the
    // query alone, and anything without an image is useless here.
    .filter(
      (record) =>
        record.is_public_domain &&
        record.image_id &&
        record.artwork_type_title === 'Painting',
    )
    .slice(0, limit)
}

async function download(record: ArticRecord, key: string, index: number): Promise<ArtAsset | null> {
  // 843px is the width the museum's IIIF endpoint serves reliably; larger
  // requests are refused. Plenty for a banner, and kind to their bandwidth.
  //
  // The identifying user-agent is required on the image endpoint too, not just
  // the API — without it every request comes back 403.
  const source = `${IIIF}/${record.image_id}/full/843,/0/default.jpg`
  const response = await fetch(source, {
    headers: { 'AIC-User-Agent': 'Roro demo media (contact: demo@roro.example)' },
  })
  if (!response.ok) {
    console.log(`    ✗ ${record.title ?? record.id}: image ${response.status}`)
    return null
  }

  const original = Buffer.from(await response.arrayBuffer())
  const filename = `${key}-${index + 1}.webp`

  const processed = await sharp(original)
    .resize(1400, 900, { fit: 'cover', position: 'attention' })
    .webp({ quality: 82, effort: 4 })
    .toBuffer()

  const metadata = await sharp(processed).metadata()
  await writeFile(path.join(OUTPUT_DIR, filename), processed)

  return {
    id: `PUBLIC_ART:${filename}`,
    filename,
    path: path.relative(process.cwd(), path.join(OUTPUT_DIR, filename)),
    purpose: 'COVER_IMAGE',
    variant: key,
    sourceType: 'public-domain-museum',
    sourceUrl: `https://www.artic.edu/artworks/${record.id}`,
    sourceAuthor: record.artist_title ?? 'Unknown artist',
    sourceTitle: record.title ?? 'Untitled',
    sourceDate: record.date_display,
    medium: record.medium_display,
    institution: 'Art Institute of Chicago',
    licenceNote:
      'Public domain (CC0). Released by the Art Institute of Chicago under its Open Access policy. ' +
      'Attribution recorded voluntarily — crediting the maker is the point.',
    width: metadata.width ?? 0,
    height: metadata.height ?? 0,
    byteSize: processed.byteLength,
    sha256: createHash('sha256').update(processed).digest('hex'),
    obtainedOn: OBTAINED_ON,
  }
}

async function main(): Promise<void> {
  await mkdir(OUTPUT_DIR, { recursive: true })
  const assets: ArtAsset[] = []

  for (const { key, q, count } of QUERIES) {
    process.stdout.write(`  ${key}: searching…`)
    const records = await search(q, count)
    process.stdout.write(` ${records.length} public-domain results\n`)

    for (const [index, record] of records.entries()) {
      try {
        const asset = await download(record, key, index)
        if (asset) {
          assets.push(asset)
          console.log(`    ✓ ${asset.sourceTitle} — ${asset.sourceAuthor}`)
        }
      } catch (error) {
        console.log(`    ✗ ${record.title}: ${String(error).slice(0, 80)}`)
      }
    }
  }

  // Merge into the existing manifest rather than replacing it: the generated
  // artwork entries still describe files that are on disk.
  const existing = JSON.parse(await readFile(MANIFEST, 'utf8')) as {
    note: string
    assets: unknown[]
  }

  const merged = {
    ...existing,
    note:
      existing.note +
      ' Some imagery is real artwork sourced from the Art Institute of Chicago Open Access ' +
      'collection: every such file is public domain, made by a named artist, and recorded below ' +
      'with its creator, title, date, museum object page and licence.',
    assets: [
      ...existing.assets.filter(
        (asset) => (asset as { sourceType?: string }).sourceType !== 'public-domain-museum',
      ),
      ...assets,
    ],
  }

  await writeFile(MANIFEST, `${JSON.stringify(merged, null, 2)}\n`)

  const bytes = assets.reduce((total, asset) => total + asset.byteSize, 0)
  console.log(
    `\n  ${assets.length} artworks, ${(bytes / 1024 / 1024).toFixed(1)} MB, attribution written.`,
  )
}

main().catch((error: unknown) => {
  console.error('Fetch failed:', error)
  process.exitCode = 1
})
