import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@/lib/auth'
import type { DbClient } from '@/lib/db'

vi.mock('./search-service', () => ({ indexEntity: vi.fn(async () => undefined) }))
vi.mock('@/lib/badges', () => ({ syncBadges: vi.fn(async () => undefined) }))

const {
  ACCENT_COLORS,
  STOREFRONT_TEMPLATES,
  isSafeExternalUrl,
  setAvatar,
  setFeatured,
  setSocialLinks,
  setStorefront,
  updateProfile,
} = await import('./profile-service')

const actor: SessionUser = {
  id: 'u1',
  email: 'nova@example.com',
  emailVerifiedAt: new Date(),
  handle: 'novasound',
  handleDisplay: 'novasound',
  displayName: 'Nova',
  role: 'PRODUCER',
  staffRole: null,
  status: 'ACTIVE',
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function fakeClient(options: { assets?: any[]; tracks?: any[]; services?: any[] } = {}) {
  const state = { profile: { id: 'p1', userId: 'u1' } as any, links: [] as any[], queries: [] as any[] }

  const matches = (row: any, where: any) =>
    Object.entries(where).every(([key, value]) => {
      if (value === null || typeof value !== 'object') return row[key] === value
      return true
    })

  const client = {
    profile: {
      findUnique: async () => ({ ...state.profile }),
      update: async ({ data }: any) => {
        state.profile = { ...state.profile, ...data }
        return { ...state.profile }
      },
    },
    asset: {
      findFirst: async ({ where }: any) => {
        state.queries.push(where)
        return (options.assets ?? []).find((asset) => matches(asset, where)) ?? null
      },
    },
    track: {
      findFirst: async ({ where }: any) => {
        state.queries.push(where)
        return (options.tracks ?? []).find((track) => matches(track, where)) ?? null
      },
    },
    service: {
      findFirst: async ({ where }: any) => {
        state.queries.push(where)
        return (options.services ?? []).find((service) => matches(service, where)) ?? null
      },
    },
    socialLink: {
      deleteMany: async () => {
        state.links = []
        return { count: 0 }
      },
      createMany: async ({ data }: any) => {
        state.links.push(...data)
        return { count: data.length }
      },
      findMany: async () => [...state.links],
    },
  }

  return { client: client as unknown as DbClient, state }
}
/* eslint-enable @typescript-eslint/no-explicit-any */

describe('isSafeExternalUrl', () => {
  it('accepts http and https', () => {
    expect(isSafeExternalUrl('https://novasound.example/tracks')).toBe(true)
    expect(isSafeExternalUrl('http://novasound.example')).toBe(true)
  })

  it('rejects every other scheme', () => {
    for (const url of [
      'javascript:alert(1)',
      'data:text/html;base64,PHNjcmlwdD4=',
      'file:///etc/passwd',
      'vbscript:msgbox(1)',
      'not a url',
      '//novasound.example',
    ]) {
      expect(isSafeExternalUrl(url)).toBe(false)
    }
  })
})

describe('setSocialLinks', () => {
  it('stores links in the given order', async () => {
    const { client, state } = fakeClient()
    await setSocialLinks(
      actor,
      [
        { platform: 'instagram', url: 'https://instagram.com/novasound' },
        { platform: 'website', url: 'https://novasound.example' },
      ],
      client,
    )
    expect(state.links.map((link) => link.position)).toEqual([0, 1])
  })

  it('refuses a javascript: link', async () => {
    const { client, state } = fakeClient()
    await expect(
      setSocialLinks(actor, [{ platform: 'website', url: 'javascript:alert(1)' }], client),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    expect(state.links).toHaveLength(0)
  })

  it('refuses an unknown platform', async () => {
    const { client } = fakeClient()
    await expect(
      setSocialLinks(actor, [{ platform: 'myspace', url: 'https://example.com' }], client),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
  })
})

describe('setStorefront', () => {
  it('accepts only known template keys and accent names', async () => {
    const { client, state } = fakeClient()
    await setStorefront(actor, { template: STOREFRONT_TEMPLATES[1], accentColor: ACCENT_COLORS[2] }, client)
    expect(state.profile.storefrontTemplate).toBe(STOREFRONT_TEMPLATES[1])
    expect(state.profile.accentColor).toBe(ACCENT_COLORS[2])
  })

  it('refuses markup, CSS and arbitrary colours', async () => {
    const { client } = fakeClient()
    for (const template of ['<script>alert(1)</script>', 'classic; body{display:none}', 'custom']) {
      await expect(setStorefront(actor, { template }, client)).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
      })
    }
    await expect(setStorefront(actor, { accentColor: '#ff0000' }, client)).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    })
  })
})

describe('setAvatar', () => {
  it('scopes the asset lookup to the actor, purpose and readiness', async () => {
    const { client, state } = fakeClient({
      assets: [{ id: 'a1', ownerId: 'u1', purpose: 'AVATAR', status: 'READY' }],
    })
    await setAvatar(actor, 'a1', client)
    expect(state.queries[0]).toMatchObject({ id: 'a1', ownerId: 'u1', purpose: 'AVATAR', status: 'READY' })
    expect(state.profile.avatarAssetId).toBe('a1')
  })

  it('refuses an asset owned by someone else', async () => {
    const { client } = fakeClient({
      assets: [{ id: 'a1', ownerId: 'someone-else', purpose: 'AVATAR', status: 'READY' }],
    })
    await expect(setAvatar(actor, 'a1', client)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })
})

describe('setFeatured', () => {
  it('refuses a track the actor does not own', async () => {
    const { client } = fakeClient({ tracks: [{ id: 't1', producerId: 'someone-else', deletedAt: null }] })
    await expect(setFeatured(actor, { trackId: 't1' }, client)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('features the actor’s own service', async () => {
    const { client, state } = fakeClient({ services: [{ id: 's1', providerId: 'u1', deletedAt: null }] })
    await setFeatured(actor, { serviceId: 's1' }, client)
    expect(state.profile.featuredServiceId).toBe('s1')
  })
})

describe('updateProfile', () => {
  it('normalises a country code and rejects a non-code', async () => {
    const { client, state } = fakeClient()
    await updateProfile(actor, { country: 'de' }, client)
    expect(state.profile.country).toBe('DE')
    await expect(updateProfile(actor, { country: 'Germany' }, client)).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    })
  })

  it('deduplicates list fields and caps their length', async () => {
    const { client, state } = fakeClient()
    await updateProfile(actor, { genres: ['Trap', 'Trap', ' Drill '] }, client)
    expect(state.profile.genres).toEqual(['Trap', 'Drill'])

    await expect(
      updateProfile(actor, { genres: Array.from({ length: 20 }, (_, i) => `genre-${i}`) }, client),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
  })
})
