import { beforeEach, expect, it, vi } from 'vitest'
import { OFFICIAL_SYNC_ORIGIN } from '@/lib/self-hosted-sync/service-source'

const profile = vi.hoisted(() => ({ id: 'active', state: 'connected', serverUrl: '' }))
const select = vi.fn(async (_sql: string, args: unknown[] = []) => {
  const [workspaceType] = args
  if (!workspaceType) return []
  return [{
    workspaceId: `workspace-${workspaceType}`,
    profileId: profile.id,
    workspaceType,
    serverUrl: profile.serverUrl,
    localRoot: '/vault',
    syncEpoch: null,
    appliedSequence: '0',
  }]
})
vi.mock('@tauri-apps/plugin-sql', () => ({
  default: { load: async () => ({ select, execute: async () => ({ rowsAffected: 0 }) }) },
}))
vi.stubGlobal('window', {})
vi.mock('@/lib/self-hosted-sync/profile', () => ({
  getActiveProfileId: async () => profile.id,
  getProfile: async () => profile,
}))
vi.mock('@/lib/self-hosted-sync/workspaces', () => ({ getCurrentWorkspaceRoot: async () => '/vault' }))

const { createSelfHostedAlmanacRemotes } = await import('./self-hosted-transport')

beforeEach(() => {
  profile.serverUrl = OFFICIAL_SYNC_ORIGIN
})

it.each([OFFICIAL_SYNC_ORIGIN, 'https://SYNC.notegen.top:443/'])(
  'does not create either V3 remote for the official connected profile (%s)',
  async serverUrl => {
    profile.serverUrl = serverUrl
    expect(await createSelfHostedAlmanacRemotes()).toEqual({ account: null, library: null })
  },
)

it('creates both V3 remotes for a connected custom service', async () => {
  profile.serverUrl = 'https://sync.example.test'
  const { account, library } = await createSelfHostedAlmanacRemotes()
  expect(account).not.toBeNull()
  expect(library).not.toBeNull()
})
