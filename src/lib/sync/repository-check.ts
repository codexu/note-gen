import { Store } from '@tauri-apps/plugin-store'
import type useSettingStore from '@/stores/setting'

import { RepoNames, SyncStateEnum, type GithubRepoInfo, type UserInfo } from './github.types'
import type { GiteeRepoInfo } from './gitee'
import { GitlabInstanceType, type GitlabProjectInfo, type GitlabUserInfo } from './gitlab.types'
import type { GiteaRepositoryInfo, GiteaUserInfo } from './gitea.types'
import { getGiteaConnection } from './gitea-connection'
import { getOptionalSyncRepoName } from './repo-utils'
import { classifySyncFailure } from './sync-recovery'
import { SYNC_REPO_PLATFORMS, type SyncRepoPlatform } from './workspace-repos'

export type RepositoryCheckResult = 'success' | 'not-found' | 'missing-token' | 'error'
export type RepositoryCreateResult = 'created' | 'missing-token' | 'create-error'
export type RepositoryListResult = {
  status: 'success' | 'missing-token' | 'error'
  repositories: string[]
}

export type AccountFailure = 'rejected' | 'denied' | 'rateLimited' | 'unavailable'

export interface RepositoryCheckSnapshot {
  accountFailure?: AccountFailure
  result: RepositoryCheckResult
  github?: { userInfo?: UserInfo; repoInfo?: GithubRepoInfo }
  gitee?: { userInfo?: Record<string, unknown>; repoInfo?: GiteeRepoInfo }
  gitlab?: { userInfo?: GitlabUserInfo; repoInfo?: GitlabProjectInfo }
  gitea?: { userInfo?: GiteaUserInfo; repoInfo?: GiteaRepositoryInfo }
}

interface CheckContext {
  platform: SyncRepoPlatform
  token: string
  revision?: string
  key: string
}

interface CheckEntry {
  snapshot?: RepositoryCheckSnapshot
  inFlight?: Promise<RepositoryCheckSnapshot>
  callers?: Set<() => boolean>
  stopped?: boolean
}

class RepositoryCheckCancelled extends Error {}

function assertCheckActive(isActive: () => boolean) {
  if (!isActive()) throw new RepositoryCheckCancelled('Repository check is no longer active')
}

interface GitProviderTarget {
  workspacePath: string
  repo: string
  context: CheckContext
}

const TOKEN_KEYS: Record<Exclude<SyncRepoPlatform, 'gitea'>, string> = {
  github: 'accessToken',
  gitee: 'giteeAccessToken',
  gitlab: 'gitlabAccessToken',
}

const repositoryChecks = new Map<string, CheckEntry>()
const accountChecks = new Map<string, CheckEntry>()
const activeProviderTargets = new Map<SyncRepoPlatform, string>()
const listeners = new Set<() => void>()

function getSettingsProviderTarget(platform: SyncRepoPlatform, settings: ReturnType<typeof useSettingStore.getState>): GitProviderTarget {
  const repos = {
    github: settings.githubCustomSyncRepo,
    gitee: settings.giteeCustomSyncRepo,
    gitlab: settings.gitlabCustomSyncRepo,
    gitea: settings.giteaCustomSyncRepo,
  }
  const tokens = {
    github: settings.accessToken,
    gitee: settings.giteeAccessToken,
    gitlab: settings.gitlabAccessToken,
    gitea: settings.giteaAccessToken,
  }
  const token = tokens[platform].trim()
  const instanceType = platform === 'gitlab' ? settings.gitlabInstanceType : ''
  const customUrl = platform === 'gitlab' ? settings.gitlabCustomUrl : ''
  return {
    workspacePath: settings.workspacePath,
    repo: repos[platform].trim() || (settings.workspacePath ? '' : RepoNames.sync),
    context: platform === 'gitea' ? giteaContext(token, settings.giteaConnectionRevision)
      : { platform, token, key: JSON.stringify([platform, token, instanceType, customUrl.trim()]) },
  }
}

function getProviderTargetKey(target: GitProviderTarget) {
  return JSON.stringify([target.workspacePath, target.repo, target.context.key])
}

export function subscribeRepositoryChecks(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function notifyRepositoryChecks() {
  listeners.forEach(listener => listener())
}

function giteaContext(token: string, revision: string): CheckContext {
  return { platform: 'gitea', token, revision, key: JSON.stringify(['gitea', revision]) }
}

async function getCheckContext(platform: SyncRepoPlatform): Promise<CheckContext> {
  if (platform === 'gitea') {
    const { token, revision } = await getGiteaConnection()
    return giteaContext(token, revision)
  }
  const store = await Store.load('store.json')
  const [token, instanceType, customUrl] = await Promise.all([
    store.get<string>(TOKEN_KEYS[platform]),
    platform === 'gitlab' ? store.get<string>(`${platform}InstanceType`) : undefined,
    platform === 'gitlab' ? store.get<string>(`${platform}CustomUrl`) : undefined,
  ])
  return {
    platform,
    token: token?.trim() || '',
    key: JSON.stringify([
      platform,
      token?.trim() || '',
      instanceType || (platform === 'gitlab' ? GitlabInstanceType.OFFICIAL : ''),
      customUrl?.trim() || '',
    ]),
  }
}

function getRepositoryKey(context: CheckContext, repo: string) {
  return JSON.stringify([context.key, repo.trim()])
}

async function inspectAccount(context: CheckContext, isActive: () => boolean): Promise<RepositoryCheckSnapshot> {
  assertCheckActive(isActive)
  if (!context.token) return { result: 'missing-token' }

  try {
    switch (context.platform) {
      case 'github': {
        const { getUserInfo } = await import('./github')
        assertCheckActive(isActive)
        const response = await getUserInfo(context.token, { accountCheck: true })
        return response
          ? { result: 'success', github: { userInfo: response.data as UserInfo } }
          : { result: 'error' }
      }
      case 'gitee': {
        const { getUserInfo } = await import('./gitee')
        assertCheckActive(isActive)
        const userInfo = await getUserInfo() as Record<string, unknown> | undefined
        return userInfo && typeof userInfo.login === 'string'
          ? { result: 'success', gitee: { userInfo } }
          : { result: 'error' }
      }
      case 'gitlab': {
        const { getUserInfo } = await import('./gitlab')
        assertCheckActive(isActive)
        return { result: 'success', gitlab: { userInfo: await getUserInfo(context.token, { accountCheck: true }) } }
      }
      case 'gitea': {
        const { getUserInfo } = await import('./gitea')
        assertCheckActive(isActive)
        const userInfo = await getUserInfo(context.revision, { accountCheck: true })
        await import('@/stores/setting').then(module => module.default.getState().refreshGiteaConnection())
        if ((await getGiteaConnection()).revision !== context.revision) {
          throw new RepositoryCheckCancelled('Gitea connection changed')
        }
        return { result: 'success', gitea: { userInfo } }
      }
    }
  } catch (error) {
    if (error instanceof RepositoryCheckCancelled) throw error
    assertCheckActive(isActive)
    // Only account requests can reject a token. A repo may be inaccessible to a valid account.
    if (classifySyncFailure(error) === 'rate-limit') return { result: 'error', accountFailure: 'rateLimited' }
    const message = error instanceof Error ? error.message : ''
    const accountFailure = /\bHTTP 401\b/.test(message) ? 'rejected'
      : /\bHTTP 403\b/.test(message) ? 'denied'
        : 'unavailable'
    return { result: 'error', accountFailure }
  }
}

function requestCachedCheck(
  cache: Map<string, CheckEntry>,
  key: string,
  inspect: (isActive: () => boolean) => Promise<RepositoryCheckSnapshot>,
  force: boolean,
  caller: () => boolean,
  notify = false,
): Promise<RepositoryCheckSnapshot> {
  assertCheckActive(caller)
  const existing = cache.get(key)
  const waitForResult = (entry: CheckEntry, promise: Promise<RepositoryCheckSnapshot>) => {
    entry.callers?.add(caller)
    return promise.finally(() => { entry.callers?.delete(caller) })
  }
  if (existing?.inFlight && !existing.stopped) return waitForResult(existing, existing.inFlight)
  if (existing?.snapshot && !force) return Promise.resolve(existing.snapshot)

  const entry: CheckEntry = { snapshot: existing?.snapshot, callers: new Set([caller]), stopped: false }
  const stop = () => {
    entry.stopped = true
    entry.inFlight = undefined
    if (cache.get(key) === entry && !entry.snapshot) cache.delete(key)
  }
  const isActive = () => {
    if (entry.stopped) return false
    if (Array.from(entry.callers ?? []).some(check => check())) return true
    stop()
    return false
  }
  const complete = (snapshot: RepositoryCheckSnapshot) => {
    assertCheckActive(isActive)
    entry.snapshot = snapshot
    entry.inFlight = undefined
    if (notify && cache.get(key) === entry) notifyRepositoryChecks()
    return snapshot
  }
  cache.set(key, entry)
  const promise = Promise.resolve().then(() => {
    assertCheckActive(isActive)
    return inspect(isActive)
  }).then(complete).catch(error => {
    if (error instanceof RepositoryCheckCancelled || !isActive()) {
      stop()
      throw error instanceof RepositoryCheckCancelled ? error : new RepositoryCheckCancelled()
    }
    console.error('Failed to cache repository connection check:', error)
    return complete({ result: 'error' })
  })
  entry.inFlight = promise
  return waitForResult(entry, promise)
}

function checkAccount(context: CheckContext, force = false, isActive: () => boolean = () => true): Promise<RepositoryCheckSnapshot> {
  return requestCachedCheck(accountChecks, context.key, active => inspectAccount(context, active), force, isActive)
}

async function inspectRepository(context: CheckContext, repo: string, force: boolean, isActive: () => boolean): Promise<RepositoryCheckSnapshot> {
  assertCheckActive(isActive)
  const account = await checkAccount(context, force, isActive)
  assertCheckActive(isActive)
  if (account.result !== 'success') return account

  try {
    switch (context.platform) {
      case 'github': {
        const { checkSyncRepoState } = await import('./github')
        assertCheckActive(isActive)
        const repoInfo = await checkSyncRepoState(repo) as GithubRepoInfo | undefined | false
        return { ...account, result: repoInfo ? 'success' : 'not-found', github: { ...account.github, repoInfo: repoInfo || undefined } }
      }
      case 'gitee': {
        const { checkSyncRepoState } = await import('./gitee')
        assertCheckActive(isActive)
        const repoInfo = await checkSyncRepoState(repo)
        return { ...account, result: repoInfo ? 'success' : 'not-found', gitee: { ...account.gitee, repoInfo: repoInfo || undefined } }
      }
      case 'gitlab': {
        const { checkSyncProjectState } = await import('./gitlab')
        assertCheckActive(isActive)
        const repoInfo = await checkSyncProjectState(repo)
        return { ...account, result: repoInfo ? 'success' : 'not-found', gitlab: { ...account.gitlab, repoInfo: repoInfo || undefined } }
      }
      case 'gitea': {
        const { checkSyncRepoState } = await import('./gitea')
        assertCheckActive(isActive)
        const repoInfo = await checkSyncRepoState(repo, context.revision)
        return { ...account, result: repoInfo ? 'success' : 'not-found', gitea: { ...account.gitea, repoInfo: repoInfo || undefined } }
      }
    }
  } catch (error) {
    if (error instanceof RepositoryCheckCancelled) throw error
    assertCheckActive(isActive)
    console.error(`Failed to check ${context.platform} repository:`, error)
    return { ...account, result: 'error' }
  }
}

function requestRepositoryCheck(context: CheckContext, repo: string, force = false, isActive: () => boolean = () => true): Promise<RepositoryCheckSnapshot> {
  const key = getRepositoryKey(context, repo)
  return requestCachedCheck(repositoryChecks, key, async active => {
    const snapshot = await inspectRepository(context, repo.trim(), force, active)
    assertCheckActive(active)
    const currentContext = await getCheckContext(context.platform)
    assertCheckActive(active)
    if (currentContext.key !== context.key) throw new RepositoryCheckCancelled()
    return snapshot
  }, force, isActive, true)
}

/** Warm only the selected platform and workspace; the request caches deduplicate it. */
export async function warmupRepositoryChecks(): Promise<void> {
  try {
    const store = await Store.load('store.json')
    const primaryBackupMethod = await store.get<string>('primaryBackupMethod')
      || (await import('@/stores/setting')).default.getState().primaryBackupMethod
    const platform = SYNC_REPO_PLATFORMS.find(candidate => candidate === primaryBackupMethod)
    if (!platform) return
    const [workspacePath, repo, context, { default: useSettingStore }] = await Promise.all([
      store.get<string>('workspacePath'),
      getOptionalSyncRepoName(platform),
      getCheckContext(platform),
      import('@/stores/setting'),
    ])
    const target = { workspacePath: workspacePath || '', repo, context }
    const isActive = () => {
      const settings = useSettingStore.getState()
      return settings.primaryBackupMethod === platform
        && getProviderTargetKey(getSettingsProviderTarget(platform, settings)) === getProviderTargetKey(target)
    }
    if (!isActive()) return
    if (repo) await requestRepositoryCheck(context, repo, false, isActive)
    else await checkAccount(context, false, isActive)
  } catch (error) {
    if (error instanceof RepositoryCheckCancelled) return
    console.error('Failed to initialize repository checks:', error)
  }
}

export async function getCachedRepositoryCheckSnapshot(
  platform: SyncRepoPlatform,
  repo: string,
): Promise<RepositoryCheckSnapshot | undefined> {
  const context = await getCheckContext(platform)
  const entry = repositoryChecks.get(getRepositoryKey(context, repo))
  try {
    return await (entry?.inFlight || entry?.snapshot)
  } catch (error) {
    if (error instanceof RepositoryCheckCancelled) return entry?.snapshot
    throw error
  }
}

export async function getCachedRepositoryCheck(platform: SyncRepoPlatform, repo: string): Promise<RepositoryCheckResult | undefined> {
  return (await getCachedRepositoryCheckSnapshot(platform, repo))?.result
}

export function getVerifiedRepository(
  platform: SyncRepoPlatform,
  settings: ReturnType<typeof useSettingStore.getState>,
  repo?: string,
) {
  const target = getSettingsProviderTarget(platform, settings)
  const name = repo ?? target.repo
  if (!name || !target.context.token) return
  const snapshot = repositoryChecks.get(getRepositoryKey(target.context, name))?.snapshot
  if (snapshot?.result === 'success') return snapshot[platform]?.repoInfo
}

export async function checkRepository(
  platform: SyncRepoPlatform,
  repo: string,
  options: { force?: boolean } = {},
): Promise<RepositoryCheckResult> {
  const context = await getCheckContext(platform)
  return (await requestRepositoryCheck(context, repo, options.force)).result
}

async function applySnapshot(
  platform: SyncRepoPlatform,
  snapshot: RepositoryCheckSnapshot | undefined,
  target: GitProviderTarget,
  isActive: () => boolean = () => true,
) {
  const [{ default: useSyncStore }, { default: useSettingStore }] = await Promise.all([
    import('@/stores/sync'),
    import('@/stores/setting'),
  ])
  if (!isActive()) return
  const currentTarget = getSettingsProviderTarget(platform, useSettingStore.getState())
  if (getProviderTargetKey(currentTarget) !== getProviderTargetKey(target)) return
  const state = snapshot?.result === 'success' ? SyncStateEnum.success : SyncStateEnum.fail
  const providerChecks = { ...useSyncStore.getState().providerChecks, [platform]: 'settled' as const }
  switch (platform) {
    case 'github':
      useSyncStore.setState({ userInfo: snapshot?.github?.userInfo, syncRepoInfo: snapshot?.github?.repoInfo, syncRepoState: state, providerChecks })
      if (snapshot?.github?.userInfo) useSettingStore.setState({ githubUsername: snapshot.github.userInfo.login })
      break
    case 'gitee':
      useSyncStore.setState({ giteeUserInfo: snapshot?.gitee?.userInfo, giteeSyncRepoInfo: snapshot?.gitee?.repoInfo, giteeSyncRepoState: state, providerChecks })
      break
    case 'gitlab':
      useSyncStore.setState({ gitlabUserInfo: snapshot?.gitlab?.userInfo, gitlabSyncProjectInfo: snapshot?.gitlab?.repoInfo, gitlabSyncProjectState: state, providerChecks })
      if (snapshot?.gitlab?.userInfo) useSettingStore.setState({ gitlabUsername: snapshot.gitlab.userInfo.username })
      break
    case 'gitea':
      useSyncStore.setState({ giteaUserInfo: snapshot?.gitea?.userInfo, giteaSyncRepoInfo: snapshot?.gitea?.repoInfo, giteaSyncRepoState: state, providerChecks })
      break
  }
}

interface ProviderCheckOptions {
  force?: boolean
  check?: boolean
  isActive?: () => boolean
}

/** Background restores are restricted to the selected platform; force is an explicit settings check. */
async function checkGitSyncProvider(platform: SyncRepoPlatform, options: ProviderCheckOptions) {
  if (options.isActive && !options.isActive()) return
  const [{ default: useSettingStore }, { default: useSyncStore }] = await Promise.all([
    import('@/stores/setting'),
    import('@/stores/sync'),
  ])
  const settings = useSettingStore.getState()
  if ((options.isActive && !options.isActive()) || (!options.force && settings.primaryBackupMethod !== platform)) return
  const target = getSettingsProviderTarget(platform, settings)
  const targetKey = getProviderTargetKey(target)
  if (activeProviderTargets.get(platform) !== targetKey || !useSyncStore.getState().providerChecks[platform] || options.force || options.check) {
    activeProviderTargets.set(platform, targetKey)
    useSyncStore.getState().setProviderChecking(platform)
  }
  const isCurrent = () => activeProviderTargets.get(platform) === targetKey
    && (!options.isActive || options.isActive())
    && (options.force || useSettingStore.getState().primaryBackupMethod === platform)
    && getProviderTargetKey(getSettingsProviderTarget(platform, useSettingStore.getState())) === targetKey
  try {
    const [repo, context] = await Promise.all([getOptionalSyncRepoName(platform), getCheckContext(platform)])
    if (!isCurrent() || repo !== target.repo || context.key !== target.context.key) return
    const snapshot = repo
      ? options.force || options.check
        ? await requestRepositoryCheck(context, repo, options.force, isCurrent)
        : await getCachedRepositoryCheckSnapshot(platform, repo)
      : await checkAccount(context, options.force, isCurrent)
    if (!isCurrent()) return
    const [currentRepo, currentContext] = await Promise.all([getOptionalSyncRepoName(platform), getCheckContext(platform)])
    if (!isCurrent() || currentRepo !== repo || currentContext.key !== context.key) return
    await applySnapshot(platform, repo ? snapshot : snapshot && { ...snapshot, result: 'not-found' }, target, isCurrent)
    // A valid account can still need its first repository.
    if (!isCurrent()) return
    return { verified: Boolean(snapshot?.[platform]?.userInfo), accountFailure: snapshot?.accountFailure }
  } catch (error) {
    if (error instanceof RepositoryCheckCancelled) return
    if (isCurrent()) await applySnapshot(platform, { result: 'error' }, target, isCurrent)
    throw error
  }
}

export async function restoreGitSyncProviderStatus(platform: SyncRepoPlatform, options: ProviderCheckOptions = {}) {
  return (await checkGitSyncProvider(platform, options))?.verified
}

export function refreshGitSyncProviderStatus(platform: SyncRepoPlatform, options: { isActive?: () => boolean } = {}) {
  return checkGitSyncProvider(platform, { ...options, force: true })
}

export async function createRepository(platform: SyncRepoPlatform, repo: string): Promise<RepositoryCreateResult> {
  const context = await getCheckContext(platform)
  if (!context.token) return 'missing-token'

  try {
    const account = await checkAccount(context)
    if (platform === 'gitea' && account.result !== 'success') return 'create-error'
    let snapshot: RepositoryCheckSnapshot
    switch (platform) {
      case 'github': {
        const { createSyncRepo } = await import('./github')
        const repoInfo = await createSyncRepo(repo, true) as GithubRepoInfo | undefined | false
        if (!repoInfo) return 'create-error'
        snapshot = { ...account, result: 'success', github: { ...account.github, repoInfo } }
        break
      }
      case 'gitee': {
        const { createSyncRepo } = await import('./gitee')
        const repoInfo = await createSyncRepo(repo, true)
        if (!repoInfo) return 'create-error'
        snapshot = { ...account, result: 'success', gitee: { ...account.gitee, repoInfo } }
        break
      }
      case 'gitlab': {
        const { createSyncProject } = await import('./gitlab')
        const repoInfo = await createSyncProject(repo, true)
        if (!repoInfo) return 'create-error'
        snapshot = { ...account, result: 'success', gitlab: { ...account.gitlab, repoInfo } }
        break
      }
      case 'gitea': {
        const { createSyncRepo } = await import('./gitea')
        const repoInfo = await createSyncRepo(repo, true, context.revision)
        if (!repoInfo) return 'create-error'
        snapshot = { ...account, result: 'success', gitea: { ...account.gitea, repoInfo } }
        break
      }
    }
    if ((await getCheckContext(platform)).key === context.key) {
      repositoryChecks.set(getRepositoryKey(context, repo), { snapshot })
      notifyRepositoryChecks()
    }
    return 'created'
  } catch (error) {
    console.error(`Failed to create ${platform} repository:`, error)
    return 'create-error'
  }
}
export async function listRepositories(
  platform: SyncRepoPlatform,
): Promise<RepositoryListResult> {
  const context = await getCheckContext(platform)
  if (!context.token) return { status: 'missing-token', repositories: [] }

  try {
    let repositories: string[] = []
    switch (platform) {
      case 'github': {
        const { listUserRepositories } = await import('./github')
        repositories = await listUserRepositories()
        break
      }
      case 'gitee': {
        const { listUserRepositories } = await import('./gitee')
        repositories = await listUserRepositories()
        break
      }
      case 'gitlab': {
        const { listUserRepositories } = await import('./gitlab')
        repositories = await listUserRepositories()
        break
      }
      case 'gitea': {
        const { listUserRepositories } = await import('./gitea')
        repositories = await listUserRepositories(context.revision)
        if ((await getCheckContext(platform)).key !== context.key) return { status: 'error', repositories: [] }
        break
      }
    }

    return {
      status: 'success',
      repositories: Array.from(new Set(repositories.map(repo => repo.trim()).filter(Boolean))),
    }
  } catch (error) {
    console.error(`Failed to list ${platform} repositories:`, error)
    return { status: 'error', repositories: [] }
  }
}
