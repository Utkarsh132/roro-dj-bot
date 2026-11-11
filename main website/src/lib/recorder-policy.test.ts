import { describe, expect, it } from 'vitest'
import config from '../../next.config'

describe('same-origin recorder policy', () => {
  it('permits intended recorder paths only, with no wildcard media-device delegation', async () => {
    const headers = await config.headers!()
    const global = headers.find((entry) => entry.source === '/:path*')!
    expect(global.headers.find((header) => header.key === 'Permissions-Policy')?.value).toBe('camera=(), microphone=(), geolocation=()')
    for (const path of ['/lyrics', '/lyric-dj/:path*']) {
      const entry = headers.find((header) => header.source === path)!
      expect(entry.headers.find((header) => header.key === 'Permissions-Policy')?.value).toBe('camera=(), microphone=(self), geolocation=()')
      expect(headers.indexOf(entry)).toBeGreaterThan(headers.indexOf(global))
    }
  })
})
