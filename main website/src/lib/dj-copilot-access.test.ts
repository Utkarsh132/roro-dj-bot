import { beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetEnvForTests } from './env'
const mocks = vi.hoisted(() => ({ findMany: vi.fn() }))
vi.mock('./db', () => ({ db: { featureFlag: { findMany: mocks.findMany } } }))
import { CopilotAccessError, grantKey, readCopilotPolicy, requireCopilotPolicy } from './dj-copilot-access'

beforeEach(() => { vi.clearAllMocks(); __resetEnvForTests({ NODE_ENV: 'test', RORO_DJ_BETA_MODE: 'true' }); mocks.findMany.mockResolvedValue([]) })
describe('exact existing-identity Copilot policy', () => {
  it('fails closed on missing global or grant rows despite forced flags', async () => {
    __resetEnvForTests({ NODE_ENV: 'test', RORO_DJ_BETA_MODE: 'true', FEATURE_FLAGS_FORCE_ON: 'DJ_COPILOT' })
    expect(await readCopilotPolicy('owner-a')).toEqual({ enabled: false, beta_required: true, approved: false })
    mocks.findMany.mockResolvedValue([{ key: 'DJ_COPILOT', isEnabled: true, rolloutPercent: 100 }])
    expect(() => requireCopilotPolicy({ enabled: true, beta_required: true, approved: false })).toThrow(CopilotAccessError)
    expect((await readCopilotPolicy('owner-a')).approved).toBe(false)
  })
  it('requires exact immutable user ID and fully enabled grant; never handle matching', async () => {
    mocks.findMany.mockResolvedValue([{ key: 'DJ_COPILOT', isEnabled: true, rolloutPercent: 100 },
      { key: grantKey('owner-a'), isEnabled: true, rolloutPercent: 100 }])
    const owner = await readCopilotPolicy('owner-a'); expect(owner.approved).toBe(true); requireCopilotPolicy(owner)
    expect((await readCopilotPolicy('owner-b')).approved).toBe(false)
  })
  it('uses fresh reads so withdrawal and independent disable take effect immediately', async () => {
    mocks.findMany.mockResolvedValueOnce([{ key: 'DJ_COPILOT', isEnabled: true, rolloutPercent: 100 }, { key: grantKey('owner-a'), isEnabled: true, rolloutPercent: 100 }])
    expect((await readCopilotPolicy('owner-a')).approved).toBe(true)
    mocks.findMany.mockResolvedValueOnce([{ key: 'DJ_COPILOT', isEnabled: false, rolloutPercent: 100 }])
    const policy = await readCopilotPolicy('owner-a'); expect(policy.enabled).toBe(false)
    expect(() => requireCopilotPolicy(policy)).toThrow('temporarily disabled')
    expect(mocks.findMany).toHaveBeenCalledTimes(2)
  })
  it('environment disable fails closed without a database query', async () => {
    __resetEnvForTests({ NODE_ENV: 'test', RORO_DJ_BETA_MODE: 'true', RORO_DJ_COPILOT_ENABLED: 'false' })
    expect((await readCopilotPolicy('owner-a')).enabled).toBe(false); expect(mocks.findMany).not.toHaveBeenCalled()
  })
  it('retains legacy behavior outside explicit beta while respecting explicit global off', async () => {
    __resetEnvForTests({ NODE_ENV: 'test' })
    expect(await readCopilotPolicy('owner-a')).toEqual({ enabled: true, beta_required: false, approved: true })
    mocks.findMany.mockResolvedValue([{ key: 'DJ_COPILOT', isEnabled: false, rolloutPercent: 0 }])
    expect((await readCopilotPolicy('owner-a')).enabled).toBe(false)
  })
  it('propagates unavailable authority and rejects malformed IDs instead of granting access', async () => {
    mocks.findMany.mockRejectedValue(new Error('synthetic unavailable'))
    await expect(readCopilotPolicy('owner-a')).rejects.toThrow('unavailable')
    expect(() => grantKey('../owner-a')).toThrow()
  })
  it('rejects malformed policy/flag shapes instead of treating strings as permission', async () => {
    expect(() => requireCopilotPolicy({ enabled: 'false', beta_required: true, approved: true } as never)).toThrow('unavailable')
    mocks.findMany.mockResolvedValue([{ key: 'DJ_COPILOT', isEnabled: 'true', rolloutPercent: 100 }])
    await expect(readCopilotPolicy('owner-a')).rejects.toThrow('unavailable')
  })
})
