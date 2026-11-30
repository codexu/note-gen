// 同步排除配置

// ==================== 文件同步排除规则 ====================

export interface SyncExcludePattern {
  pattern: string
  description: string
}

// 默认排除规则
export const DEFAULT_SYNC_EXCLUDE_PATTERNS: SyncExcludePattern[] = [
  { pattern: '.notegen/', description: '应用配置目录' },
  { pattern: '.almanac/', description: 'Almanac 同步中繼資料目錄' },
  { pattern: '.almanac-trash/', description: 'App 内最近删除目录' },
  { pattern: '*.tmp', description: '临时文件' },
  { pattern: '*.bak', description: '备份文件' },
  { pattern: '*.swp', description: '编辑器临时文件' },
  { pattern: 'Thumbs.db', description: 'Windows 缩略图' },
  { pattern: '.DS_Store', description: 'macOS 系统文件' },
  { pattern: '*.lock', description: '锁定文件' },
]

const PRIVATE_SYNC_CREDENTIALS_DIRECTORY = '.notegen-sync-credentials'

export function isBM25CacheFile(path: string): boolean {
  return /(?:^|[/\\])bm25\.db(?:-(?:wal|shm|journal))?$/i.test(path)
}

export function assertSyncableWorkspaceFile(path: string): void {
  if (isBM25CacheFile(path)) throw new Error('The local BM25 cache is excluded from synchronization')
}

export function shouldExcludeSelfHostedWorkspaceEntry(name: string, isDirectory = false): boolean {
  return name === '.notegen' || name === '.almanac-trash' || name === '.almanac' || name === '.DS_Store' || name.endsWith('.tmp')
    || name.toLowerCase() === PRIVATE_SYNC_CREDENTIALS_DIRECTORY
    || (!isDirectory && isBM25CacheFile(name))
}

// 检查路径是否应该排除在同步之外
export function shouldExclude(path: string): boolean {
  if (isBM25CacheFile(path)) return true
  const excludePatterns = getExcludePatterns()

  for (const pattern of excludePatterns) {
    if (matchPattern(pattern, path)) {
      return true
    }
  }

  return false
}

// 通配符匹配
function matchPattern(pattern: string, path: string): boolean {
  // 目录模式（以 / 结尾）
  if (pattern.endsWith('/')) {
    return path.startsWith(pattern)
  }

  // 文件名模式
  if (pattern.startsWith('*.')) {
    const ext = pattern.slice(1) // *.tmp -> .tmp
    return path.endsWith(ext) || path.includes(`.tmp${ext}`) // 处理 .tmp.txt 的情况
  }

  // 简单字符串匹配
  return path === pattern || path.includes(pattern)
}

// 获取排除模式（从配置读取或使用默认值）
export function getExcludePatterns(): string[] {
  // TODO: 从配置读取用户自定义的排除规则
  return DEFAULT_SYNC_EXCLUDE_PATTERNS.map(p => p.pattern)
}

// ==================== 只存本机的研究资料 ====================

// Fork（almanac ALMNC-96）：研究 journal 只在這台裝置的 SQLite（research_* 表），第一版明訂不納入同步。
// 研究提案和它在 store.json 的紀錄（提案紀錄、先放著）也只能留在本機：任何同步路徑傳出時排除、收到時忽略，
// 也不因為遠端沒有就刪掉本機的。隔離區（researchQuarantineV1）整個 key 排除，見下面的 ALWAYS_SYNC_EXCLUDED_FIELDS。
// V3 同步（lib/almanac-sync/tables/proposals）、收集 store 的同步入口、舊的設定同步共用這份判斷。
//
// 刻意放在這個檔、不另開模組也不 import lib/research-map：stores/setting 引用這個檔，幾乎每條動態載入鏈都經過它；
// 在這裡多帶幾個模組，Turbopack 的 chunk 組合數會放大到讓 `next build` 內部 panic。
// 判斷必須和 lib/research-map/proposal-adapter 的 isResearchProposal 一致（有測試對照）。
const RESEARCH_PREFIX = 'research:'
const isResearchId = (id: unknown): boolean => typeof id === 'string' && id.startsWith(RESEARCH_PREFIX)
const hasResearchMark = (proposal: Fields): boolean =>
  proposal.research !== undefined || proposal.researchReview !== undefined || isResearchId(proposal.id)

type Fields = Record<string, unknown>
const isFields = (value: unknown): value is Fields => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/** 工作台項目 key（collect:research:…）：提案紀錄、先放著用它當鍵。 */
export const isResearchCardKey = (key: unknown): boolean => typeof key === 'string' && key.startsWith(`collect:${RESEARCH_PREFIX}`)

/** 研究收集項目：命名空間 id，或任何一則提案帶研究記號。 */
export function isResearchCollectItem(item: unknown): boolean {
  if (!isFields(item)) return false
  return isResearchId(item.id)
    || (Array.isArray(item.proposals) && item.proposals.some(proposal => isFields(proposal) && hasResearchMark(proposal)))
}

/** 研究卡自己的提案紀錄，或指向研究卡的取代紀錄（另一台沒有那張卡，收到只會讓舊提案消失）。 */
export function isResearchTrailEntry(key: string, entry: unknown): boolean {
  return isResearchCardKey(key) || (isFields(entry) && isResearchCardKey(entry.supersededBy))
}

// ---------- 舊的設定同步：整個 key 一起傳、但裡面混著研究資料的 store.json 值 ----------

interface MixedKey {
  /** 值的形狀是不是認得（清單或對照表）。 */
  readable(value: unknown): boolean
  /** 切成「只留本機的研究部分」和「可以同步的其他部分」。 */
  split(value: unknown): { research: unknown, shared: unknown, hasResearch: boolean }
  join(research: unknown, shared: unknown): unknown
  empty(): unknown
}

const createdAtOf = (item: unknown) => isFields(item) && typeof item.createdAt === 'number' ? item.createdAt : 0

const list: MixedKey = {
  readable: Array.isArray,
  split(value) {
    const items = value as unknown[]
    const research = items.filter(isResearchCollectItem)
    return { research, shared: items.filter(item => !isResearchCollectItem(item)), hasResearch: research.length > 0 }
  },
  // 和收集 store 一樣：新的在前。
  join: (research, shared) => [...research as unknown[], ...shared as unknown[]].sort((left, right) => createdAtOf(right) - createdAtOf(left)),
  empty: () => [],
}

function map(isResearch: (key: string, entry: unknown) => boolean): MixedKey {
  return {
    readable: isFields,
    split(value) {
      const entries = Object.entries(value as Fields)
      const research = entries.filter(([key, entry]) => isResearch(key, entry))
      return {
        research: Object.fromEntries(research),
        shared: Object.fromEntries(entries.filter(([key, entry]) => !isResearch(key, entry))),
        hasResearch: research.length > 0,
      }
    },
    join: (research, shared) => ({ ...shared as Fields, ...research as Fields }),
    empty: () => ({}),
  }
}

const MIXED_KEYS: Record<string, MixedKey | undefined> = {
  collectItems: list,
  proposalTrail: map(isResearchTrailEntry),
  workbenchAside: map(isResearchCardKey),
}

export const holdsDeviceLocalResearch = (key: string): boolean => Object.hasOwn(MIXED_KEYS, key)

/** 可以離開這台裝置的部分。 */
export function withoutDeviceLocalResearch(key: string, value: unknown): unknown {
  const mixed = holdsDeviceLocalResearch(key) ? MIXED_KEYS[key] : undefined
  return mixed?.readable(value) ? mixed.split(value).shared : value
}

/** 過濾後什麼都不剩（比對快照時，空的和沒有這個 key 視為一樣）。 */
export function isEmptySharedValue(key: string, value: unknown): boolean {
  const mixed = holdsDeviceLocalResearch(key) ? MIXED_KEYS[key] : undefined
  return Boolean(mixed?.readable(value)) && Object.keys(value as object).length === 0
}

/** 把同步來的值套到本機：研究部分一律用本機的，同步來的研究資料丟掉。 */
export function keepDeviceLocalResearch(key: string, incoming: unknown, local: unknown): unknown {
  const mixed = holdsDeviceLocalResearch(key) ? MIXED_KEYS[key] : undefined
  if (!mixed) return incoming
  const mine = mixed.readable(local) ? mixed.split(local) : null
  // 同步來的值讀不懂：本機有研究資料就整個不動。
  if (!mixed.readable(incoming)) return mine?.hasResearch ? local : incoming
  const { shared } = mixed.split(incoming)
  return mine?.hasResearch ? mixed.join(mine.research, shared) : shared
}

/** 同步要刪掉這個 key 時還得留下的值；本機沒有研究資料就回 undefined（照刪）。 */
export function deviceLocalRemainder(key: string, local: unknown): unknown {
  const mixed = holdsDeviceLocalResearch(key) ? MIXED_KEYS[key] : undefined
  if (!mixed?.readable(local) || !mixed.split(local).hasResearch) return undefined
  return keepDeviceLocalResearch(key, mixed.empty(), local)
}

// ==================== 设置同步排除规则 ====================

export interface SyncExclusionOptions {
  excludeSensitiveConfig?: boolean
}

export const ALWAYS_SYNC_EXCLUDED_FIELDS: string[] = [
  // 运行时、设备和页面会话状态
  'version',
  'initialSetupDismissed',
  'agentCorePromptVersion',
  'activeFilePath',
  'activeTabId',
  // These contain open files, device-local paths and transient panel state.
  // In particular, removing a note updates the layout during sync itself.
  'editorWorkspaceLayout',
  'outlineOpenByFile',
  'outlineWidth',
  'leftSidebarTab',
  'leftSidebarVisible',
  'centerPanelVisible',
  'rightSidebarVisible',
  'fileSidebarVisible',
  'noteSidebarVisible',
  'currentTagId',
  'currentAi',
  'currentPromptId',
  'lastOrganizeTemplateId',
  'mcp.selectedServerIds',
  'recordFilters',
  'globalSearchFilter',
  'collapsibleList',
  'currentPage',
  'fileTreeScrollTop',
  'lastSettingPage',
  'lastRecordPage',
  'openTabs',
  'pin',
  'ignoredVersion',
  'analyticsInstallId',
  'analyticsLastActiveDate',
  'analyticsSeenVersions',
  'desktopOnboardingProgress',
  'lastVectorProcessTime',
  'ragIndexNeedsRebuild',
  // Index execution and consent belong to this device's local database.
  'ragKnowledgeIndexPaused',
  'ragStructuredKnowledgeConsent',
  // Portable Wiki scope/language settings live in its Markdown index. Execution
  // preferences and workspace-local identities stay on this device.
  'wikiDeviceId',
  'wikiRemoteIdentities',
  'wikiSettingsByContext',
  'wikiGeneratedNotes',
  'wikiPreferencesInitialized',
  'wikiWorkspaceModelsInitialized',
  'wikiDefaultEnabled',
  'wikiModel',
  'wikiLastContextsByWorkspace',
  'vectorAutoCalcDisabled',
  'vectorExcludedFiles',
  'learnedContextWindows',

  // 可重新生成或重新获取的本地缓存
  'githubReleasesCache',
  'noteGenDefaultModelsCache',
  'noteGenModelPolicyCache',
  'providerTemplatesCache',
  'remoteSkills.searchCache',
  'lastDownloadedRagSnapshot',
  'recordFilterTags',

  // 文件、画布和应用数据同步的本地进度
  'canvasSyncVersions',
  'conversationSyncVersions',
  'conversationSyncInitialized',
  'memorySyncInitialized',
  'pendingRecordAssetRemoteDeletions',
  // A remote preference must not change this device's sync scope or scheduler.
  'autoSync',
  'giteeAutoSync',
  'gitlabAutoSync',
  'giteaAutoSync',
  'autoPullOnOpen',
  'syncStaticAssets',
  'autoDataSyncEnabled',
  'autoRecordSyncEnabled',
  'autoSettingsSyncEnabled',
  'autoConversationSyncEnabled',
  'autoVectorEnabled',
  'closeBehavior',
  'autostartMinimized',
  // 开发者能力只控制当前设备，不能由其他设备远程开启。
  'developerMode',
  'developerPerformanceInfo',
  // Fork（almanac ALMNC-96.3）：研究工作稿只在這台裝置，實驗開關也不跟著同步。
  'almanacResearchMapV1',
  'almanacLivePagesV1',
  // Fork（almanac ALMNC-96.8）：讀不懂的研究資料（含原文）留在本機。collectItems 等裡面的研究部分另外在過濾與合併時處理。
  'researchQuarantineV1',
  // Local execution/collection permissions and installed capabilities.
  'agentPermissionMode',
  'lastAgentEditPermission',
  'autoReadClipboard',
  'clipboardMonitor',
  'clipboardMonitorEnabled',
  'activeOcrProviderId',
  // User CSS can alter or hide the entire interface, so another device must not apply it remotely.
  'customCss',
  'excludeSensitiveConfig',
  // Fork（almanac ALMNC-45）：電子紙只在這台 Mac 用區網連線；token 不能離開這台機器，設定與清單也不跟著同步。
  'einkSettings',
  'einkToken',
  'einkPins',
  'einkPrivateItems',
  // Fork（almanac ALMNC-46）：稍後讀清單含擷取下來的文章全文，留在本機
  'einkReadLater',
  // Fork（almanac ALMNC-47）：今日簡報的回顧卡出現紀錄與知識報告送出紀錄
  'einkBriefingLog',
  // Fork（almanac ALMNC-85.2）：V3 同步開關、首次同步狀態、主力裝置的本機請求與快取都是裝置層級（設計 M9、M10、1.8）。
  'almanacV3Sync',
  'almanacV3SyncFirstCompletedAt',
  'almanacV3SyncLaneKeys',
  'almanacPrimaryDeviceRequest',
  'almanacDevicesCache',
  // Fork（almanac ALMNC-85.4，設計 2.16、第 8 節 4A）：裝置層級的 V3 設定各台分開。新／舊介面開關（一台切換不能把其他台也切過去）、
  // 側欄收合、開工卡（本機的任務）、每週整理的上次執行時間與研究員本週用量（背景工作只在主力裝置跑，1A）。
  'almanacUiMode',
  'almanacSidebarVaultCollapsed',
  'almanacSidebarAgentsCollapsed',
  'almanacJobCardsV1',
  'almanacReviewLastRun',
  'almanacExplorationResearchUsage',
  // 另一台的「等你回話」、這台還沒有那段對話時的暫存（V3 同步的本機簿記）。
  'almanacAwaitingRemote',
  'syncedFileShas',
  'lastSyncTimes',
  'lastRestoreTimes',
  'fileLocks',
  'syncQueue',
  'lastAppliedRemoteRev',
  'deviceId',
  'selfHostedDeviceId',
  'autoDataSyncDirtyDomains',
  'autoDataSyncLastLocalUploadMetaUpdatedAtMs',
  'autoDataSyncLastAppliedRemoteMetaUpdatedAtMs',
  'autoDataSyncLastLocalUploadMeta',
  'autoDataSyncLastAppliedRemoteMeta',
  'autoDataSyncRecordSnapshots',
  'platformSwitchRecovery',
  // The primary provider belongs to this device and its verified switch transaction.
  'primaryBackupMethod',
  'autoDataSyncBaselineFingerprints',
  'autoDataSyncMemorySettingsMigrated',
  // Development builds may have written this local-only diagnostic key.
  'autoConversationSyncDiagnostic',
  'lastRecordTagId',
  // 云盘文件夹备份由各设备独立配置，不能覆盖另一台设备的本地路径和执行状态。
  'managedBackupDirectory',
  'managedBackupSchedule',
  'managedBackupRetention',
  'managedBackupLastSuccessAt',
  'managedBackupLastError',
  'cloudFolderSyncConfig',
  'pendingOneDriveConfig',
  'oneDriveAuthTokens',
  'iosWorkspaceFolderAccess',
  'iosWorkspaceFolderAccessHistory',
  // 工作区和资源目录是设备本地状态，任何隐私设置下都不能跨设备覆盖。
  'workspacePath',
  'workspaceHistory',
  'selfHostedDeferredWorkspacePaths',
  'selfHostedServerUrlDraft',
  'selfHostedServiceSource',
  'selfHostedConnectionReviewProfileId',
  'selfHostedInitialLibraryChoice',
  'selfHostedExperimentalAcknowledged',
  'selfHostedExperimentalNoticeDismissed',
  'assetsPath',
  'workspaceSyncRepos',
  'githubCustomSyncRepo',
  'giteeCustomSyncRepo',
  'gitlabCustomSyncRepo',
  'giteaCustomSyncRepo',
  // Keep the Gitea token and its instance on the device that configured them.
  'giteaConnection',
  'giteaInstanceType',
  'giteaCustomUrl',
  'giteaAccessToken',
  'giteaBranch',
  // Refreshed from this device's credentials; not portable user preferences.
  'githubUsername',
  'giteeUsername',
  'gitlabUsername',
  'giteaUsername',
  'githubImageUsername',
  // A loopback/system proxy on one device is not usable on another device.
  'proxy',
  'proxyCustomURL',
  'systemProxy',
]

export const SENSITIVE_SYNC_EXCLUDED_FIELDS: string[] = [
  'appFontFamily',
  'uiScale',
  'contentTextScale',
  'aiModelList',
  's3SyncConfig',
  'webdavSyncConfig',
  'imageHostingConfig',
  'useImageRepo',
  'mainImageHosting',
  's3Config',
  'smms',
  'picgo',
  'lskyImageConfig',
  'webdavImageConfig',
  'customHttpImageConfig',
  'cloudinaryImageConfig',
  'imageKitImageConfig',
  'qiniuImageConfig',
  'upyunImageConfig',
  'mcpServers',
  'mcp.servers',
]

export const SYNC_EXCLUDED_FIELDS: string[] = [
  ...ALWAYS_SYNC_EXCLUDED_FIELDS,
  ...SENSITIVE_SYNC_EXCLUDED_FIELDS,
]

const SENSITIVE_SYNC_FIELD_PATTERNS = [
  'apikey',
  'accesskey',
  'accesskeyid',
  'accesstoken',
  'password',
  'secret',
  'token',
  'credential',
]

// GitLab stores project IDs under repository-specific keys, without ':' scopes.
// Keep this rule narrow so unrelated GitLab preferences remain syncable.
const ALWAYS_SYNC_EXCLUDED_FIELD_PATTERNS = [/^gitlab_.+_project_id(?::.*)?$/]

function matchesSyncField(fieldName: string, field: string): boolean {
  return fieldName === field || fieldName.startsWith(`${field}:`)
}

// Fork（almanac ALMNC-85.2，設計 M9）：V3 同步接手的 store key（almanacRssFeeds、collectItems…）。
// 只有在 V3 同步開著、而且首次上傳成功後才由 almanac-sync runtime 設定；關掉 V3 同步就清空，這些 key 回到設定同步。
let almanacLaneExcludedFields: string[] = []

export function setAlmanacLaneExcludedFields(fields: string[]): void {
  almanacLaneExcludedFields = [...new Set(fields)]
}

export function getAlmanacLaneExcludedFields(): string[] {
  return [...almanacLaneExcludedFields]
}

// 检查字段是否应该被排除在同步之外
export function shouldExcludeFromSync(fieldName: string, options: SyncExclusionOptions = {}): boolean {
  const normalizedFieldName = fieldName.toLowerCase()
  const excludeSensitiveConfig = options.excludeSensitiveConfig !== false

  if (ALWAYS_SYNC_EXCLUDED_FIELDS.some(field => matchesSyncField(fieldName, field))
    || almanacLaneExcludedFields.some(field => matchesSyncField(fieldName, field))
    || ALWAYS_SYNC_EXCLUDED_FIELD_PATTERNS.some(pattern => pattern.test(fieldName))) {
    return true
  }

  if (!excludeSensitiveConfig) {
    return false
  }

  return (
    SENSITIVE_SYNC_EXCLUDED_FIELDS.some(field => matchesSyncField(fieldName, field)) ||
    SENSITIVE_SYNC_FIELD_PATTERNS.some((pattern) => normalizedFieldName.includes(pattern))
  )
}

// 从对象中过滤掉不应该同步的字段
export function filterSyncData<T extends Record<string, unknown>>(
  data: T,
  options: SyncExclusionOptions = {}
): Partial<T> {
  const filtered: Partial<T> = {}
  
  for (const key in data) {
    if (!shouldExcludeFromSync(key, options)) {
      filtered[key] = withoutDeviceLocalResearch(key, data[key]) as T[Extract<keyof T, string>]
    }
  }
  
  return filtered
}

// 合并下载的配置数据，保留本地的排除字段
export function mergeSyncData<T extends Record<string, unknown>>(
  localData: T,
  remoteData: Partial<T>,
  options: SyncExclusionOptions = {}
): T {
  const merged = { ...localData } as T
  
  for (const [key, value] of Object.entries(remoteData)) {
    if (!shouldExcludeFromSync(key, options)) {
      merged[key as keyof T] = value as T[keyof T]
    }
  }
  
  return merged
}

// Fork（almanac ALMNC-96）：把同步（下載、平台切換、還原）的結果寫進 store.json 一律走這兩個。
// 寫的當下再讀一次本機值：研究部分以現在的為準，不能用下載前讀到的舊清單蓋掉剛送出的研究卡。
interface SyncedSettingStore {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<unknown>
  delete(key: string): Promise<unknown>
}

type SyncedSettingWriter = Pick<SyncedSettingStore, 'get' | 'set'>

export async function writeSyncedSetting(store: SyncedSettingWriter, key: string, value: unknown): Promise<void> {
  await store.set(key, holdsDeviceLocalResearch(key) ? keepDeviceLocalResearch(key, value, await store.get(key)) : value)
}

export async function deleteSyncedSetting(store: SyncedSettingStore, key: string): Promise<void> {
  const remainder = holdsDeviceLocalResearch(key) ? deviceLocalRemainder(key, await store.get(key)) : undefined
  if (remainder === undefined) await store.delete(key)
  else await store.set(key, remainder)
}
