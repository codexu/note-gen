import { appDataDir } from '@tauri-apps/api/path'
import { BaseDirectory, exists } from '@tauri-apps/plugin-fs'
import { Store } from '@tauri-apps/plugin-store'
import emitter from '@/lib/emitter'
import type { Mark } from '@/db/marks'
import type { SyncPlatform } from '@/types/sync'
import { getMarkLocalAssetPaths } from './record-assets'
import { CONVERSATION_SYNC_ASSETS_DIRECTORY, getMessageImageReferences, type ConversationSyncMessage } from './conversation-sync'
import { fileSyncContentHash } from './file-sync-proof'
import { gitBlobVersion, normalizeRemoteVersion } from './remote-content-cache'
import { downloadRemoteBytesWithVersion, getRemoteFileMetadata } from './remote-library'
import { replaceSyncSnapshot } from './guarded-local-write'
import { isSyncHidden, syncInteractionDelay } from './sync-scheduling'
import { canResumeTransfer, recoveryDelay } from './sync-recovery'

type Domain = 'records' | 'conversations'
type Media = Pick<ConversationSyncMessage, 'image' | 'images' | 'imageAnalyses'> & { id: number }
const position = { records: 0, conversations: 0 }
// Rotate past unavailable assets so the first few missing files do not
// monopolize the network budget on small or repeatedly scanned pages.
const startAt = new Map<string, number>()
let nextDomain: Domain = 'records'
let nextCheck = 0

async function candidates(domain: Domain) {
  const db = await import('@/db').then(module => module.getDb())
  if (domain === 'records') {
    const rows = await db.select<Pick<Mark, 'id' | 'type' | 'url' | 'content'>[]>(
      'select id, type, url, content from marks where deleted = 0 and id > $1 order by id limit 12', [position.records])
    position.records = rows.length === 12 ? rows[11].id : 0
    return rows.flatMap(getMarkLocalAssetPaths).filter(path =>
      /^(?:image|screenshot|recordings|record-inline-assets|link-assets)\//.test(path)
      && !/[\\:\0]/.test(path) && path.split('/').every(part => part && !part.startsWith('.')))
  }
  const rows = await db.select<Media[]>(
    'select id, image, images, imageAnalyses from chats where id > $1 order by id limit 12', [position.conversations])
  position.conversations = rows.length === 12 ? rows[11].id : 0
  return rows.flatMap(getMessageImageReferences)
}

// Only fill holes. Never publish from this scan or overwrite an existing file.
// Even if the metadata timestamp did not change, an interrupted attachment
// download can therefore finish on a later idle pass.
export async function repairDataAssets(
  platform: SyncPlatform, domains: readonly string[], valid: (domain: Domain) => boolean,
) {
  if (Date.now() < nextCheck || isSyncHidden() || syncInteractionDelay()) return
  const domain = ([nextDomain, nextDomain === 'records' ? 'conversations' : 'records'] as const)
    .find(key => domains.includes(key) && valid(key))
  if (!domain) return
  nextDomain = domain === 'records' ? 'conversations' : 'records'
  nextCheck = Date.now() + 30_000
  const current = () => valid(domain) && !isSyncHidden() && !syncInteractionDelay()
  const page = domain + ':' + position[domain]
  const paths = [...new Set(await candidates(domain))]
  if (!paths.length || !current()) return
  const start = (startAt.get(page) ?? 0) % paths.length
  if (startAt.size >= 512) startAt.clear()
  const { targetIdentity } = await import('./platform-switch-plan')
  const identity = await targetIdentity(platform)
  const store = await Store.load('store.json')
  let requests = 0
  const restored: string[] = []
  for (let index = 0; index < Math.min(paths.length, 24); index++) {
    if (!current() || requests >= 3) break
    const offset = (start + index) % paths.length
    const path = paths[offset]
    startAt.set(page, offset + 1)
    if (await exists(path, { baseDir: BaseDirectory.AppData })) continue
    requests++
    try {
      const name = path.split('/').pop()!
      const remote = domain === 'records' ? '.data/assets/records/' + path : CONVERSATION_SYNC_ASSETS_DIRECTORY + '/' + name
      const expected = await getRemoteFileMetadata(remote, 'data', platform)
      const version = normalizeRemoteVersion(expected?.version)
      if (!expected || !version || !current()) continue
      const file = await downloadRemoteBytesWithVersion(remote, 'data', platform)
      if (!file.content.length || (expected.size !== undefined && file.content.length !== expected.size)) continue
      if (['github', 'gitee', 'gitlab', 'gitea'].includes(platform)) {
        if (await gitBlobVersion(file.content, version.length) !== version) continue
      } else if (normalizeRemoteVersion(file.version) !== version) continue
      if (domain === 'conversations' && await fileSyncContentHash(file.content) !== name.split('.')[0].toLowerCase()) continue
      if (!current() || await store.get('platformSwitchRecovery') || identity !== await targetIdentity(platform)) break
      await replaceSyncSnapshot(await appDataDir(), path, null, file.content, current)
      restored.push(path)
    } catch (error) {
      if (canResumeTransfer(error)) {
        nextCheck = Date.now() + recoveryDelay(error, 0)
        break
      }
      // A missing or unverifiable asset cannot prevent the next repair.
    }
  }
  if (domain === 'records' && restored.length) emitter.emit('record-assets-downloaded', { paths: restored })
}
