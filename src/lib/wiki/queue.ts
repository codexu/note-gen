import { getKnowledgeSource, registerArticleKnowledgeSource } from '@/db/knowledge'
import { getAllMarkdownFiles } from '@/lib/files'
import { getKnowledgeArticleImportRevision } from '@/lib/knowledge-article-import'
import { estimateTokens } from '@/lib/ai/token-counter'
import {
  commitWikiSourceRevision, failWikiJob, getWikiJob, getWikiMeta, getWikiPage, getWikiRevision, getWikiRevisionInput, getWikiSourceState,
  hasReadyWikiSourcePage, isWikiPageDeletionCurrent, listWikiJobs, listWikiSourceStates,
  removeWikiJob, requeueFailedWikiJobs, setWikiMeta, upsertWikiJob, upsertWikiPage, upsertWikiSourceState,
} from '@/db/wiki'
import { canOrganizeWikiPage, canRunWikiJob, wikiJobNeedsBackup, WIKI_MANUAL_RECOVERY_ERRORS, type WikiContext, type WikiJob, type WikiSettings, type WikiSourceReference, type WikiSourceState, type WikiSourceStatus } from '@/types/wiki'
import { assertWikiContextCurrent, captureWikiSelectionGuard, captureWikiWorkspaceGuard, getWikiContext } from './context'
import { addWikiScope, getWikiSettings, isWikiArticlePathSelected, isWikiSourceSelected, normalizeWikiScopeId, removeWikiScope, updateWikiSettings } from './settings'
import {
  visitWikiArticleDocuments, getLocalWikiSourceStableId, getWikiSourceAvailability, getWikiSourceDocument,
  getWikiSourcePolicy, isWikiSourceDocumentAllowed, resolveWikiSourceReference,
  scanWikiArticle, wikiHash, type WikiArticleScan, type WikiSourceMetadata,
} from './sources'
import {
  buildWikiSourceInputHash, compileWikiSource, compileWikiTopic, getWikiSourceGeneration,
  invalidateWikiSourcePages, scheduleWikiTopics, WikiSourceChangedError,
  wikiSourceWithEvidence,
} from './compiler'
import { isWikiAbort, isWikiConfigurationError } from './ai'
import { beginWikiActivity, endWikiActivity, updateWikiActivityPaths } from '@/stores/wiki-activity'

const WIKI_SAVE_DELAY = 30_000
let running: Promise<void> | null = null
let resumeAfterDrain = false
let mutations: Promise<void> = Promise.resolve()
let timer: ReturnType<typeof setTimeout> | null = null
let controller: AbortController | null = null
let activeSourceId: string | null = null
let attached = false
let stopped = false
let pausedLocally = false
let runningWorkspaceCurrent: (() => boolean) | null = null
let controlRevision = 0
let discoveryRevision = 0
let uncompiledArticles: {
  contextId: string
  version: string
  isCurrent: () => boolean
  paths: Promise<string[]>
  sources: Map<string, Promise<WikiArticleScan | null>>
} | undefined
let scanCache: {
  contextId: string
  articles: Map<string, WikiArticleScan>
  discoveryRevision: number
  importRevision: number
  verified: boolean
  isCurrent: () => boolean
} | null = null

function isWikiContextChanged(error: unknown) {
  return error instanceof Error && (error.message === 'WIKI_CONTEXT_CHANGED' || error.message === 'WIKI_SELECTION_CHANGED')
}

function assertWorkspaceCurrent(isCurrent: () => boolean) {
  if (!isCurrent()) throw new Error('WIKI_CONTEXT_CHANGED')
}

async function operationContext(isCurrent: () => boolean, expectedContextId?: string): Promise<WikiContext> {
  assertWorkspaceCurrent(isCurrent)
  const context = expectedContextId ? await assertWikiContextCurrent(expectedContextId) : await getWikiContext()
  assertWorkspaceCurrent(isCurrent)
  return context
}

async function assertOperationCurrent(context: WikiContext, isCurrent: () => boolean) {
  await operationContext(isCurrent, context.id)
}

function isWikiSyncIncomplete(error: unknown) {
  return error instanceof Error && error.message === 'WIKI_SYNC_INCOMPLETE'
}

/** Run before taking the source mutation lock: importing an index can change the selection. */
async function prepareWikiSourceScan(context: WikiContext) {
  const settings = await getWikiSettings(context.id)
  if (!settings.enabled || !settings.started) return false
  const { pullWikiBeforeCompilation } = await import('./sync')
  try {
    return await pullWikiBeforeCompilation(context)
  } catch (error) {
    if (isWikiSyncIncomplete(error)) return false
    throw error
  }
}

function foreground() { return typeof document === 'undefined' || document.visibilityState === 'visible' }

function abortActiveWikiJob() {
  endWikiActivity()
  controller?.abort()
}

function serializeMutation(operation: () => Promise<void>) {
  const next = mutations.then(operation, operation)
  mutations = next.catch(error => { if (!isWikiContextChanged(error)) console.error('Wiki source update failed:', error) })
  return next
}

function wakeWikiQueue(delay = 0) {
  if (stopped) return
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => {
    timer = null
    void drainWikiQueue().catch(error => { if (!isWikiContextChanged(error)) console.error('Wiki queue failed:', error) })
  }, Math.max(0, delay))
}

async function registerOriginalSource(document: WikiSourceMetadata, context: WikiContext, isCurrent: () => boolean) {
  const { source } = document
  const path = source.locator.filePath
  if (!path) return
  const contentHash = document.knowledgeContentHash ?? source.contentHash
  const updatedAt = source.updatedAt ?? 0
  const previous = await getKnowledgeSource(source.sourceKey)
  if (previous?.contentHash === contentHash && previous.updatedAt === updatedAt
    && previous.title === source.title && previous.locator.filePath === path) return
  await assertOperationCurrent(context, isCurrent)
  await registerArticleKnowledgeSource(path, source.title, contentHash, updatedAt)
}

async function setSourceUnavailable(
  context: WikiContext, state: WikiSourceState, status: WikiSourceStatus, isCurrent: () => boolean,
  expectedJob?: WikiJob | null,
) {
  await assertOperationCurrent(context, isCurrent)
  if (state.status === status) return
  // An excluded or removed source can also be present in another job's topic vocabulary or synthesis input.
  if (status === 'deleted' || status === 'excluded' || activeSourceId === state.stableId) abortActiveWikiJob()
  const next: WikiSourceState = { ...state, status, version: state.version + 1, updatedAt: Date.now(), error: null }
  await upsertWikiSourceState(next)
  await assertOperationCurrent(context, isCurrent)
  try {
    await invalidateWikiSourcePages(context.id, next, isCurrent)
  } catch (error) {
    if (!isWikiSyncIncomplete(error)) throw error
    // A received deletion can precede the end of its library batch. Keep its
    // evidence locally and finish the derived writes only on a writable replica.
    const pending = await getWikiMeta<string[]>(context.id, 'deferred-source-invalidations') ?? []
    if (!pending.includes(next.stableId)) await setWikiMeta(context.id, 'deferred-source-invalidations', [...pending, next.stableId])
  }
  if (expectedJob !== null) await removeWikiJob(context.id, `source:${state.stableId}`, expectedJob)
}

async function enqueueDocument(
  document: WikiArticleScan['metadata'], context: WikiContext, settings: WikiSettings,
  options: { immediate?: boolean; force?: boolean; retry?: boolean; reconcile?: boolean },
  isCurrent: () => boolean, scanPolicy?: Awaited<ReturnType<typeof getWikiSourcePolicy>>,
) {
  if (document.source.sourceType !== 'article') return
  await assertOperationCurrent(context, isCurrent)
  const existing = await getWikiSourceState(context.id, document.source.stableId)
  // A surviving local file is not proof that a synchronized deletion was undone.
  if (options.reconcile && existing?.status === 'deleted') return
  const policy = scanPolicy ?? await getWikiSourcePolicy(context.id, settings)
  if (!isWikiSourceSelected(document.source, settings) || !policy.allows(document.source, document.derived)) {
    if (existing) await setSourceUnavailable(context, existing, 'excluded', isCurrent)
    return
  }
  await registerOriginalSource(document, context, isCurrent)
  if (!document.hasContent) {
    // An empty original has no Wiki output. Keep its scope so later edits can enqueue it.
    if (!existing || existing.status === 'excluded' || WIKI_MANUAL_RECOVERY_ERRORS.includes(existing.error ?? '')) return
    const job = await getWikiJob(context.id, `source:${existing.stableId}`)
    if (!WIKI_MANUAL_RECOVERY_ERRORS.includes(job?.error ?? '')) {
      await setSourceUnavailable(context, existing, 'excluded', isCurrent, job)
    }
    return
  }
  const stableId = document.source.stableId
  const pageId = `source:${wikiHash(stableId)}`
  const revision = await getWikiRevisionInput(context.id, existing?.revisionId)
  let generation = await getWikiSourceGeneration(context.id, stableId, settings, revision?.generation)
  if (options.force) {
    generation++
    await setWikiMeta(context.id, `markdown-overwrite:${pageId}`, true)
    await setWikiMeta(context.id, `source-generation:${stableId}`, generation)
  }
  const inputHash = buildWikiSourceInputHash(document, settings, generation)
  if (!options.force && await isWikiPageDeletionCurrent(context.id, pageId, inputHash, document.source)) return
  const previousJob = await getWikiJob(context.id, `source:${document.source.stableId}`)
  await assertOperationCurrent(context, isCurrent)
  if (!options.force && !options.retry && existing?.contentHash === document.source.contentHash
    && previousJob?.inputHash === inputHash && JSON.stringify(existing.source) === JSON.stringify(document.source)) {
    if (previousJob.status === 'pending' || previousJob.status === 'running' || previousJob.status === 'failed') return
  }
  if (!options.force && existing?.status === 'ready' && existing.contentHash === document.source.contentHash
    && revision?.inputHash === inputHash && await hasReadyWikiSourcePage(context.id, pageId, stableId, inputHash)) {
    if (JSON.stringify(existing.source) !== JSON.stringify(document.source)) {
      await upsertWikiSourceState({ ...existing, source: document.source, sourceKey: document.source.sourceKey,
        version: existing.version + 1, updatedAt: Date.now() })
    }
    return
  }
  const next: WikiSourceState = {
    contextId: context.id, stableId: document.source.stableId, sourceKey: document.source.sourceKey,
    sourceType: document.source.sourceType, source: document.source,
    contentHash: document.source.contentHash, status: 'pending', revisionId: existing?.revisionId ?? null,
    version: (existing?.version ?? 0) + 1, updatedAt: Date.now(), error: null,
  }
  if (activeSourceId === document.source.stableId) abortActiveWikiJob()
  await upsertWikiSourceState(next)
  await assertOperationCurrent(context, isCurrent)
  if (existing?.revisionId) await invalidateWikiSourcePages(context.id, next, isCurrent)
  await upsertWikiJob({
    id: `source:${document.source.stableId}`, contextId: context.id, sourceKey: document.source.sourceKey,
    kind: 'source', inputHash, status: 'pending', stage: 'source', attempts: 0,
    readyAt: Date.now() + (options.immediate ? 0 : WIKI_SAVE_DELAY), updatedAt: Date.now(), error: null,
  })
}

export async function enqueueWikiSource(sourceKey: string, options: {
  immediate?: boolean; force?: boolean; retry?: boolean; expectedContextId?: string; reference?: WikiSourceReference
} = {}) {
  if (!sourceKey.startsWith('article:') || (options.reference && options.reference.sourceType !== 'article')) return
  const workspaceCurrent = captureWikiWorkspaceGuard()
  const context = await operationContext(workspaceCurrent, options.expectedContextId)
  const transportCurrent = await prepareWikiSourceScan(context)
  if (!transportCurrent) {
    if (options.force || options.retry) throw new Error('WIKI_SYNC_INCOMPLETE')
    return
  }
  const isCurrent = () => workspaceCurrent() && transportCurrent()
  let emptySource = false
  await serializeMutation(async () => {
    await assertOperationCurrent(context, isCurrent)
    const path = normalizeWikiScopeId((options.reference?.stableId ?? sourceKey).replace(/^article:/, ''))
    const cached = scanCache?.contextId === context.id ? scanCache.articles : null
    cached?.delete(path)
    const settings = await getWikiSettings(context.id)
    if (!settings.enabled || !settings.started) return
    // An explicit edit or retry must read the original even when the file's stat is unchanged.
    const scanned = await scanWikiArticle(path)
    await assertOperationCurrent(context, isCurrent)
    if (scanned) {
      emptySource = !scanned.metadata.hasContent
      await enqueueDocument(scanned.metadata, context, settings, options, isCurrent)
      if (isCurrent() && isWikiArticlePathSelected(path, settings)) cached?.set(path, scanned)
    } else {
      if (options.reference && (options.force || options.retry)) throw new Error('WIKI_SOURCE_NOT_FOUND')
      const stableId = options.reference?.stableId ?? await getLocalWikiSourceStableId(sourceKey)
      const state = stableId ? await getWikiSourceState(context.id, stableId) : null
      if (state) {
        const availability = await getWikiSourceAvailability(state.source)
        await setSourceUnavailable(context, state, availability === 'deleted' ? 'deleted' : 'unavailable', isCurrent)
      }
    }
    if (isCurrent()) wakeWikiQueue(options.immediate ? 0 : WIKI_SAVE_DELAY)
  })
  if (emptySource) return 'empty-source' as const
}

/** A watcher can request a new inventory before its debounced scan starts. */
export function invalidateWikiSourceInventory() { discoveryRevision++ }

export function reconcileWikiSources(expectedContextId?: string, verifyContents = false) {
  return scanWikiSources(expectedContextId, verifyContents, false)
}

/** Wait for source registration only. Compilation runs on the Wiki worker. */
export async function ensureAgentWikiSourcesReady(contextId: string) {
  const workspaceCurrent = captureWikiWorkspaceGuard()
  for (;;) {
    const revision = discoveryRevision
    const importRevision = getKnowledgeArticleImportRevision()
    await scanWikiSources(contextId, false, true)
    assertWorkspaceCurrent(workspaceCurrent)
    if (revision === discoveryRevision && importRevision === getKnowledgeArticleImportRevision()) return
  }
}

function captureArticleDiscoveryGuard() {
  const workspaceCurrent = captureWikiWorkspaceGuard()
  const assertSelection = captureWikiSelectionGuard()
  return () => {
    assertSelection()
    return workspaceCurrent()
  }
}

function scanStillCurrent(isCurrent: () => boolean) {
  try { return isCurrent() } catch (error) {
    if (!isWikiContextChanged(error)) throw error
    return false
  }
}

async function scanWikiSources(expectedContextId: string | undefined, verifyContents: boolean, forSearch: boolean) {
  const workspaceCurrent = captureWikiWorkspaceGuard()
  const context = await operationContext(workspaceCurrent, expectedContextId)
  const transportCurrent = await prepareWikiSourceScan(context)
  if (!transportCurrent) return
  assertWorkspaceCurrent(workspaceCurrent)
  const discoveryCurrent = captureArticleDiscoveryGuard()
  const revision = controlRevision
  const isCurrent = () => discoveryCurrent() && transportCurrent() && revision === controlRevision
  const previousScan = scanCache
  return serializeMutation(async () => {
    await assertOperationCurrent(context, isCurrent)
    const settings = await getWikiSettings(context.id)
    if (!settings.enabled || !settings.started || settings.paused) return
    const sourceRevision = discoveryRevision
    const importRevision = getKnowledgeArticleImportRevision()
    // The mutation queue puts us after any in-flight scan and pending file registrations.
    if (scanCache?.contextId === context.id && (forSearch || scanCache !== previousScan)
      && scanCache.discoveryRevision === sourceRevision && scanCache.importRevision === importRevision
      && (!verifyContents || scanCache.verified) && scanStillCurrent(scanCache.isCurrent)) return
    const invalidations = await getWikiMeta<string[]>(context.id, 'deferred-source-invalidations') ?? []
    for (const id of invalidations) {
      const state = await getWikiSourceState(context.id, id)
      if (state && ['deleted', 'excluded', 'unavailable'].includes(state.status)) {
        await assertOperationCurrent(context, isCurrent)
        await invalidateWikiSourcePages(context.id, state, isCurrent)
      }
    }
    if (invalidations.length) await setWikiMeta(context.id, 'deferred-source-invalidations', [])
    const policy = await getWikiSourcePolicy(context.id, settings)
    const previous = !verifyContents && scanCache?.contextId === context.id && scanCache.importRevision === importRevision
      ? scanCache.articles : null
    const articles = new Map<string, WikiArticleScan>()
    for (const file of await getAllMarkdownFiles(false, true)) {
      assertWorkspaceCurrent(isCurrent)
      const path = normalizeWikiScopeId(file.relativePath)
      if (!isWikiArticlePathSelected(path, settings) || !policy.allowsArticle(path)) continue
      const scanned = await scanWikiArticle(path, previous?.get(path))
      if (!scanned) continue
      articles.set(path, scanned)
      await enqueueDocument(scanned.metadata, context, settings, { immediate: true, reconcile: true }, isCurrent, policy)
    }
    await assertOperationCurrent(context, isCurrent)
    for (const state of await listWikiSourceStates(context.id)) {
      if (state.sourceType !== 'article' || state.status === 'deleted') continue
      const source = state.source
      const path = source.locator.filePath ?? state.stableId.slice('article:'.length)
      if (articles.has(path)) continue
      await assertOperationCurrent(context, isCurrent)
      if (!isWikiSourceSelected(source, settings) || !policy.allows(source)) {
        await setSourceUnavailable(context, state, 'excluded', isCurrent)
        continue
      }
      // Directory enumeration can fail or omit an original that is not downloaded yet.
      const original = await resolveWikiSourceReference(source)
      if (original?.derived) await setSourceUnavailable(context, state, 'excluded', isCurrent)
      else if (!original && state.status !== 'excluded') {
        const { isWikiSourceCurrent } = await import('./sync')
        if (!await isWikiSourceCurrent(source)) await setSourceUnavailable(context, state, 'unavailable', isCurrent)
      }
    }
    await assertOperationCurrent(context, isCurrent)
    scanCache = {
      contextId: context.id, articles, discoveryRevision: sourceRevision, importRevision,
      verified: !previous, isCurrent: discoveryCurrent,
    }
    wakeWikiQueue()
  })
}

async function listSelectedArticlePaths(contextId: string, settings: WikiSettings, isCurrent: () => boolean) {
  const policy = await getWikiSourcePolicy(contextId, settings)
  assertWorkspaceCurrent(isCurrent)
  const files = await getAllMarkdownFiles(false, true)
  assertWorkspaceCurrent(isCurrent)
  return files.map(file => normalizeWikiScopeId(file.relativePath))
    .filter(path => isWikiArticlePathSelected(path, settings) && policy.allowsArticle(path))
}

/** Selected originals remain readable before compilation starts and while it is paused. */
export async function listUncompiledAgentWikiArticles(contextId: string, settings: WikiSettings): Promise<WikiSourceReference[]> {
  if (!settings.enabled || settings.semanticSearchEnabled || (settings.started && !settings.paused)) return []
  const isCurrent = captureArticleDiscoveryGuard()
  const { getWikiFileCacheRevision } = await import('./files')
  const currentVersion = () => `${discoveryRevision}:${getKnowledgeArticleImportRevision()}:${getWikiFileCacheRevision(contextId)}`
  for (;;) {
    await operationContext(isCurrent, contextId)
    const version = currentVersion()
    if (uncompiledArticles?.contextId !== contextId || uncompiledArticles.version !== version
      || !scanStillCurrent(uncompiledArticles.isCurrent)) {
      uncompiledArticles = { contextId, version, isCurrent, paths: listSelectedArticlePaths(contextId, settings, isCurrent), sources: new Map() }
    }
    const scan = uncompiledArticles
    const sources: WikiSourceReference[] = []
    try {
      const [paths, states] = await Promise.all([scan.paths, listWikiSourceStates(contextId)])
      const known = new Set(states.map(state => state.sourceKey))
      for (const path of paths) {
        assertWorkspaceCurrent(isCurrent)
        if (known.has(`article:${path}`)) continue
        let pending = scan.sources.get(path)
        if (!pending) {
          pending = scanWikiArticle(path)
          scan.sources.set(path, pending)
        }
        const article = await pending
        if (article?.metadata.hasContent && !article.metadata.derived) sources.push(article.metadata.source)
      }
    } catch (error) {
      if (uncompiledArticles === scan) uncompiledArticles = undefined
      throw error
    }
    assertWorkspaceCurrent(isCurrent)
    // Reading newly imported originals can overlap a remote deletion or exclusion.
    const knownNow = new Set(sources.length ? (await listWikiSourceStates(contextId)).map(state => state.sourceKey) : [])
    await operationContext(isCurrent, contextId)
    if (version === currentVersion()) return sources.filter(source => !knownNow.has(source.sourceKey))
  }
}

class WikiTopicSourcesPendingError extends Error {
  constructor(readonly readyAt: number) {
    super('WIKI_TOPIC_SOURCES_PENDING')
    this.name = 'WikiTopicSourcesPendingError'
  }
}

class WikiTopicSourceFailedError extends Error {
  constructor(readonly sourceId: string) {
    super('WIKI_TOPIC_SOURCE_FAILED')
  }
}

/** A topic must not temporarily discard a source that is still being updated. */
async function topicDependencyDelays(
  contextId: string, topicKeys: Set<string>, settings: WikiSettings, jobs: WikiJob[],
): Promise<Map<string, number>> {
  const sourceJobs = jobs.filter(job => job.kind === 'source'
    && canRunWikiJob(job)
    && (job.status === 'pending' || job.status === 'running'))
  const delays = new Map<string, number>()
  if (!sourceJobs.length || !topicKeys.size) return delays
  const states = await listWikiSourceStates(contextId)
  const byId = new Map(states.map(state => [state.stableId, state]))
  const policy = await getWikiSourcePolicy(contextId, settings)
  const pendingSources = new Map<string, number>()
  const block = (key: string, readyAt: number) => {
    if (topicKeys.has(key)) delays.set(key, Math.max(delays.get(key) ?? 0, readyAt))
  }
  for (const job of sourceJobs) {
    const state = byId.get(job.id.replace(/^source:/, ''))
    if (!state || ['deleted', 'excluded', 'unavailable', 'failed'].includes(state.status)
      || !isWikiSourceSelected(state.source, settings) || !policy.allows(state.source)) continue
    const readyAt = Math.max(Date.now() + 1000, job.readyAt)
    const previous = state.revisionId ? await getWikiRevision(contextId, state.revisionId) : null
    if (state.status === 'ready' && previous?.inputHash === job.inputHash
      && previous.source.contentHash === state.contentHash) continue
    pendingSources.set(state.stableId, readyAt)
    if (previous) {
      for (const contribution of previous.contributions) block(contribution.topicKey, readyAt)
    } else {
      // A first extraction has no topic catalog yet. Wait for it rather than
      // paying to generate a partial topic and then immediately generating it again.
      for (const key of topicKeys) block(key, readyAt)
    }
  }
  if (pendingSources.size) for (const key of topicKeys) {
    if (delays.has(key)) continue
    const page = await getWikiPage(contextId, `topic:${key}`)
    if (!page || page.kind !== 'topic') continue
    for (const source of page.sourceRefs) {
      const readyAt = pendingSources.get(source.stableId)
      if (readyAt !== undefined) block(key, readyAt)
    }
  }
  return delays
}

async function assertTopicSourcesReady(context: WikiContext, topicKey: string, isCurrent: () => boolean) {
  // Enqueuing writes a source state before its job. Let that mutation finish
  // before inspecting dependencies so the brief intermediate state is not missed.
  await mutations
  await assertOperationCurrent(context, isCurrent)
  const settings = await getWikiSettings(context.id)
  if (!settings.enabled || !settings.started || settings.paused) throw new DOMException('Wiki task cancelled', 'AbortError')
  const jobs = await listWikiJobs(context.id)
  const delays = await topicDependencyDelays(context.id, new Set([topicKey]), settings, jobs)
  await assertOperationCurrent(context, isCurrent)
  const readyAt = delays.get(topicKey)
  if (readyAt !== undefined) throw new WikiTopicSourcesPendingError(readyAt)
  const failures = jobs.filter(job => job.kind === 'source' && canRunWikiJob(job) && job.status === 'failed')
  if (!failures.length) return
  const policy = await getWikiSourcePolicy(context.id, settings)
  const existing = await getWikiPage(context.id, `topic:${topicKey}`)
  for (const job of failures) {
    const state = await getWikiSourceState(context.id, job.id.slice('source:'.length))
    if (!state || !state.revisionId || state.status !== 'failed') continue
    const document = await resolveWikiSourceReference(state.source)
    const source = document?.source ?? state.source
    if (!isWikiSourceSelected(source, settings) || !policy.allows(source, document?.derived)) continue
    const previous = await getWikiRevision(context.id, state.revisionId)
    if (previous?.contributions.some(item => item.topicKey === topicKey)
      || existing?.sourceRefs.some(ref => ref.stableId === state.stableId)) throw new WikiTopicSourceFailedError(state.stableId)
  }
}

async function executeWikiJob(
  job: WikiJob, context: WikiContext, settings: WikiSettings, signal: AbortSignal, activityToken: string,
  isCurrent: () => boolean,
) {
  await assertOperationCurrent(context, isCurrent)
  if (!canRunWikiJob(job)) return
  const { pullWikiBeforeCompilation } = await import('./sync')
  const transportCurrent = await pullWikiBeforeCompilation(context)
  const assertTransport = () => {
    if (!transportCurrent()) throw new Error('WIKI_SYNC_INCOMPLETE')
  }
  if (signal.aborted) throw new DOMException('Wiki task cancelled', 'AbortError')
  await assertOperationCurrent(context, isCurrent)
  settings = await getWikiSettings(context.id)
  if (job.kind === 'topic') {
    const beforeCommit = async () => {
      assertTransport()
      if (signal.aborted) throw new DOMException('Wiki task cancelled', 'AbortError')
      await assertTopicSourcesReady(context, job.sourceKey, isCurrent)
      assertTransport()
      if (signal.aborted) throw new DOMException('Wiki task cancelled', 'AbortError')
    }
    await beforeCommit()
    await compileWikiTopic(job.sourceKey, context, settings, signal, sources => {
      updateWikiActivityPaths(activityToken, sources.flatMap(source => source.sourceType === 'article'
        ? [source.locator.filePath || source.sourceKey.replace(/^article:/, '')] : []))
    }, beforeCommit, transportCurrent)
    return
  }
  const state = await getWikiSourceState(context.id, job.id.slice('source:'.length))
  if (!state || ['deleted', 'excluded', 'unavailable'].includes(state.status)) throw new WikiSourceChangedError()
  if (state.sourceType !== 'article') return
  const document = await resolveWikiSourceReference(state.source)
  await assertOperationCurrent(context, isCurrent)
  if (!document) throw new Error('WIKI_SOURCE_NOT_FOUND')
  // The file can be emptied between scanning and claiming the job. Reconcile its latest contents.
  if (!document.content) throw new WikiSourceChangedError()
  updateWikiActivityPaths(activityToken, document.source.sourceType === 'article'
    ? [document.source.locator.filePath || document.source.sourceKey.replace(/^article:/, '')] : [])
  if (!isWikiSourceSelected(document.source, settings) || !await isWikiSourceDocumentAllowed(document, context.id)) throw new WikiSourceChangedError()
  if (state.status === 'ready' && state.contentHash === document.source.contentHash && state.revisionId) {
    const stableId = document.source.stableId
    const revision = await getWikiRevisionInput(context.id, state.revisionId)
    const generation = await getWikiSourceGeneration(context.id, stableId, settings, revision?.generation)
    const inputHash = buildWikiSourceInputHash(document, settings, generation)
    if (revision?.inputHash === inputHash
      && await hasReadyWikiSourcePage(context.id, `source:${wikiHash(stableId)}`, stableId, inputHash)) return
  }
  const processing = { ...state, status: 'processing' as const, version: state.version + 1, updatedAt: Date.now(), error: null }
  await assertOperationCurrent(context, isCurrent)
  assertTransport()
  await upsertWikiSourceState(processing)
  await compileWikiSource(document, context, settings, processing, signal, transportCurrent)
}

async function drainWikiQueue() {
  if (running) return running
  const isCurrent = captureWikiWorkspaceGuard()
  runningWorkspaceCurrent = isCurrent
  running = (async () => {
    const { getWikiSyncRetryDelay } = await import('./sync')
    while (!stopped && !pausedLocally && foreground() && isCurrent()) {
      await mutations
      if (!isCurrent()) break
      const context = await operationContext(isCurrent)
      const settings = await getWikiSettings(context.id)
      if (!settings.enabled || !settings.started || settings.paused) break
      const allJobs = await listWikiJobs(context.id)
      const jobs = allJobs.filter(job => job.status === 'pending')
      if (!isCurrent() || !jobs.length) break
      // A successful sync wakes the queue via wiki-synced. Keep a fallback
      // for a transport change without claiming a job during the retry delay.
      const retryDelay = getWikiSyncRetryDelay()
      if (retryDelay) {
        wakeWikiQueue(retryDelay + WIKI_SAVE_DELAY)
        break
      }
      const ready = jobs.filter(job => job.readyAt <= Date.now())
      // Ready sources run first. Topics also wait for their pending dependencies
      // whose debounce has not elapsed; unrelated topics remain free to run.
      let job = ready.find(item => item.kind === 'source')
      if (!job) {
        const topicJobs = ready.filter(item => item.kind === 'topic')
        const delays = await topicDependencyDelays(context.id, new Set(topicJobs.map(item => item.sourceKey)), settings, allJobs)
        await assertOperationCurrent(context, isCurrent)
        for (const candidate of topicJobs) {
          const readyAt = delays.get(candidate.sourceKey)
          if (readyAt === undefined) { job = candidate; break }
          await assertOperationCurrent(context, isCurrent)
          const deferred = { ...candidate, readyAt, updatedAt: Date.now() }
          if (await upsertWikiJob(deferred, candidate)) Object.assign(candidate, deferred)
        }
      }
      if (!job) {
        wakeWikiQueue(Math.max(0, Math.min(...jobs.map(item => item.readyAt)) - Date.now()))
        break
      }
      // A pause, workspace switch, or background transition may occur during
      // the asynchronous queue reads above. Do not start a stale visible job.
      await assertOperationCurrent(context, isCurrent)
      const currentSettings = await getWikiSettings(context.id)
      if (!isCurrent() || stopped || pausedLocally || !foreground() || !currentSettings.enabled
        || !currentSettings.started || currentSettings.paused) break
      const jobController = new AbortController()
      controller = jobController
      activeSourceId = job.kind === 'source' ? job.id.slice('source:'.length) : null
      const claimed: WikiJob = { ...job, status: 'running', updatedAt: Date.now() }
      let activityToken: string | undefined
      try {
        if (!await upsertWikiJob(claimed, job)) continue
        activityToken = beginWikiActivity(context, job.id,
          job.kind === 'source' && job.sourceKey.startsWith('article:') ? [job.sourceKey.slice('article:'.length)] : [])
        await executeWikiJob(job, context, currentSettings, jobController.signal, activityToken, isCurrent)
        await assertOperationCurrent(context, isCurrent)
        await removeWikiJob(context.id, job.id, claimed)
      } catch (error) {
        if (activityToken) endWikiActivity(activityToken)
        if (isWikiSyncIncomplete(error) && isCurrent()) {
          const retryDelay = getWikiSyncRetryDelay()
          await upsertWikiJob({ ...job, status: 'pending', readyAt: retryDelay ? job.readyAt : Date.now() + WIKI_SAVE_DELAY,
            updatedAt: Date.now(), error: null }, claimed)
          wakeWikiQueue(retryDelay + WIKI_SAVE_DELAY)
          break
        } else if (error instanceof WikiTopicSourceFailedError && isCurrent()) {
          await upsertWikiJob({ ...job, status: 'paused', stage: 'waiting-source', waitingSourceId: error.sourceId,
            updatedAt: Date.now(), error: null }, claimed)
        } else if (error instanceof WikiTopicSourcesPendingError && isCurrent()) {
          await upsertWikiJob({ ...job, status: 'pending', readyAt: error.readyAt, updatedAt: Date.now(), error: null }, claimed)
        } else if (jobController.signal.aborted || !isCurrent() || isWikiContextChanged(error) || isWikiAbort(error) || error instanceof WikiSourceChangedError) {
          const deferred: WikiJob = { ...job, status: 'pending', readyAt: Date.now() + 1000, updatedAt: Date.now(), error: null }
          if (!await upsertWikiJob(deferred, claimed)) continue
          if (isCurrent() && error instanceof WikiSourceChangedError && (await getWikiContext()).id === context.id) {
            if (job.kind === 'source') {
              const state = await getWikiSourceState(context.id, job.id.slice('source:'.length))
              if (!state || ['deleted', 'excluded', 'unavailable'].includes(state.status)) {
                await removeWikiJob(context.id, job.id, deferred)
              } else {
                await enqueueWikiSource(job.sourceKey, { immediate: true, reference: state.source, expectedContextId: context.id })
              }
            }
          }
        } else {
          const message = error instanceof Error ? error.message : String(error)
          let failedSource: WikiSourceState | undefined
          if (job.kind === 'source') {
            const state = await getWikiSourceState(context.id, job.id.slice('source:'.length))
            const original = state ? await resolveWikiSourceReference(state.source).catch(() => null) : null
            if (state && !['deleted', 'excluded', 'unavailable'].includes(state.status)
              && (!original || state.contentHash === original.source.contentHash)) {
              failedSource = state
            }
          }
          if (!await failWikiJob(claimed, message, failedSource)) continue
          if (isWikiConfigurationError(error)) { await updateWikiSettings({ paused: true }, context.id); break }
        }
      } finally {
        if (activityToken) endWikiActivity(activityToken)
        if (controller === jobController) {
          controller = null
          activeSourceId = null
        }
      }
    }
  })().finally(() => {
    running = null
    runningWorkspaceCurrent = null
    if (resumeAfterDrain) {
      resumeAfterDrain = false
      wakeWikiQueue()
    }
  })
  return running
}

function onWikiVisibility() {
  if (!foreground()) abortActiveWikiJob()
  else void resumeWikiQueue().catch(error => { if (!isWikiContextChanged(error)) console.error('Failed to resume Wiki queue:', error) })
}

export async function resumeWikiQueue(options: { unpause?: boolean; expectedContextId?: string } = {}) {
  const isCurrent = captureWikiWorkspaceGuard()
  const revision = controlRevision
  const context = await operationContext(isCurrent, options.expectedContextId)
  // A new workspace must wait for the aborted worker to return its old job to
  // pending before resetting and waking its own queue.
  if (running && runningWorkspaceCurrent && !runningWorkspaceCurrent()) {
    await running.catch(error => { if (!isWikiContextChanged(error)) throw error })
    await assertOperationCurrent(context, isCurrent)
  }
  let settings = await getWikiSettings(context.id)
  await assertOperationCurrent(context, isCurrent)
  if (controlRevision !== revision) return
  if (options.unpause && settings.paused) {
    await updateWikiSettings({ paused: false }, context.id)
    settings = await getWikiSettings(context.id)
    await assertOperationCurrent(context, isCurrent)
    if (controlRevision !== revision) return
  }
  if (!settings.enabled || !settings.started || settings.paused) {
    stopWikiQueue()
    return
  }
  if (!running) for (const job of await listWikiJobs(context.id)) {
    await assertOperationCurrent(context, isCurrent)
    if (!canRunWikiJob(job)) {
      await removeWikiJob(context.id, job.id, job)
      continue
    }
    if (job.status === 'running' || job.status === 'paused') {
      if (job.stage === 'waiting-source' && job.waitingSourceId) {
        const source = await getWikiSourceState(context.id, job.waitingSourceId)
        if (source?.sourceType === 'article' && source.status === 'failed') continue
      }
      await upsertWikiJob({ ...job, status: 'pending', stage: job.kind, waitingSourceId: undefined,
        readyAt: Date.now(), updatedAt: Date.now() }, job)
    }
  }
  await assertOperationCurrent(context, isCurrent)
  if (controlRevision !== revision) return
  stopped = false
  pausedLocally = false
  if (typeof document !== 'undefined' && !attached) {
    document.addEventListener('visibilitychange', onWikiVisibility)
    window.addEventListener('wiki-settings-changed', abortActiveWikiJob)
    attached = true
  }
  // The active worker may already have read its last batch before a retry was queued.
  if (running) resumeAfterDrain = true
  else wakeWikiQueue()
}

export function stopWikiQueue() {
  resumeAfterDrain = false
  scanCache = null
  controlRevision++
  stopped = true
  abortActiveWikiJob()
  if (timer) clearTimeout(timer)
  timer = null
  if (typeof document !== 'undefined' && attached) {
    document.removeEventListener('visibilitychange', onWikiVisibility)
    window.removeEventListener('wiki-settings-changed', abortActiveWikiJob)
  }
  attached = false
}

export async function pauseWikiQueue(expectedContextId?: string) {
  const isCurrent = captureWikiWorkspaceGuard()
  const context = await operationContext(isCurrent, expectedContextId)
  controlRevision++
  pausedLocally = true
  abortActiveWikiJob()
  if (timer) clearTimeout(timer)
  timer = null
  await updateWikiSettings({ paused: true }, context.id)
}

export async function startWikiCompilation(expectedContextId?: string) {
  const isCurrent = captureWikiWorkspaceGuard()
  const context = await operationContext(isCurrent, expectedContextId)
  const settings = await getWikiSettings(context.id)
  await assertOperationCurrent(context, isCurrent)
  await updateWikiSettings({ enabled: true, started: true, paused: false, language: settings.language }, context.id)
  const { ensureWikiIndexFile } = await import('./files')
  await assertOperationCurrent(context, isCurrent)
  await ensureWikiIndexFile(context.id)
  await assertOperationCurrent(context, isCurrent)
  await reconcileWikiSources(context.id)
  await resumeWikiQueue({ expectedContextId: context.id })
}

export async function estimateWikiScope(expectedContextId?: string) {
  const isCurrent = captureWikiWorkspaceGuard()
  const context = await operationContext(isCurrent, expectedContextId)
  const settings = await getWikiSettings(context.id)
  const policy = await getWikiSourcePolicy(context.id, settings)
  const files = await getAllMarkdownFiles()
  let estimatedTokens = 0
  const counts = await visitWikiArticleDocuments(files.map(file => file.relativePath), policy, isCurrent, document => {
    estimatedTokens += Math.ceil(estimateTokens(document.content) * 1.5) + 1200
  })
  await assertOperationCurrent(context, isCurrent)
  return { ...counts, estimatedTokens }
}

async function retryFailedWikiJobs(expectedContextId?: string, jobId?: string) {
  const isCurrent = captureWikiWorkspaceGuard()
  const revision = controlRevision
  const context = await operationContext(isCurrent, expectedContextId)
  if (!await requeueFailedWikiJobs(context.id, jobId)) return
  await assertOperationCurrent(context, isCurrent)
  if (revision === controlRevision) await resumeWikiQueue({ unpause: true, expectedContextId: context.id })
}

export function retryAllFailedWikiJobs(expectedContextId: string) {
  return retryFailedWikiJobs(expectedContextId)
}

export async function retryWikiJob(id: string, options: { overwriteEdited?: boolean; expectedContextId?: string } = {}) {
  if (!options.overwriteEdited) return retryFailedWikiJobs(options.expectedContextId, id)
  const isCurrent = captureWikiWorkspaceGuard()
  const revision = controlRevision
  const context = await operationContext(isCurrent, options.expectedContextId)
  const job = await getWikiJob(context.id, id)
  await assertOperationCurrent(context, isCurrent)
  if (job?.status !== 'failed' || !wikiJobNeedsBackup(job)) return
  const page = job.kind === 'topic' ? await getWikiPage(context.id, job.id) : null
  if (!canRunWikiJob(job, page)) return
  if (job.kind === 'source') {
    const state = await getWikiSourceState(context.id, job.id.slice('source:'.length))
    if (!state) throw new Error('WIKI_SOURCE_NOT_FOUND')
    const result = await enqueueWikiSource(job.sourceKey, { immediate: true, force: true,
      reference: state.source, expectedContextId: context.id })
    if (result === 'empty-source') return result
  } else {
    const settings = await getWikiSettings(context.id)
    const generation = Math.max(settings.generation, page?.generation ?? 0,
      await getWikiMeta<number>(context.id, `topic-generation:${job.sourceKey}`) ?? 0) + 1
    await assertOperationCurrent(context, isCurrent)
    await setWikiMeta(context.id, `markdown-overwrite:${job.id}`, true)
    await setWikiMeta(context.id, `topic-generation:${job.sourceKey}`, generation)
    if (!await upsertWikiJob({ ...job, status: 'pending', error: null, readyAt: Date.now(), updatedAt: Date.now() }, job)) return
  }
  await assertOperationCurrent(context, isCurrent)
  if (revision === controlRevision) await resumeWikiQueue({ unpause: true, expectedContextId: context.id })
}

export async function rebuildWikiPage(id: string, expectedContextId?: string) {
  const isCurrent = captureWikiWorkspaceGuard()
  const context = await operationContext(isCurrent, expectedContextId)
  const page = await getWikiPage(context.id, id)
  await assertOperationCurrent(context, isCurrent)
  if (!page || !canOrganizeWikiPage(page)) return
  if (page.kind === 'source') {
    const source = page.sourceRefs[0]
    if (!source) throw new Error('WIKI_SOURCE_NOT_FOUND')
    const result = await enqueueWikiSource(source.sourceKey, { immediate: true, force: true, reference: source, expectedContextId: context.id })
    if (result === 'empty-source') return result
  } else {
    await setWikiMeta(context.id, `markdown-overwrite:${page.id}`, true)
    const key = page.topicKey || page.id.replace(/^topic:/, '')
    const settings = await getWikiSettings(context.id)
    const generation = Math.max(settings.generation, page.generation ?? 0,
      await getWikiMeta<number>(context.id, `topic-generation:${key}`) ?? 0) + 1
    await assertOperationCurrent(context, isCurrent)
    await setWikiMeta(context.id, `topic-generation:${key}`, generation)
    if (page.sourceRefs.every(source => source.sourceType === 'article')) await upsertWikiPage({ ...page, status: 'stale' })
    await upsertWikiJob({ id: `topic:${key}`, contextId: context.id, sourceKey: key, kind: 'topic',
      inputHash: '', status: 'pending', stage: 'topic', attempts: 0, error: null, readyAt: Date.now(), updatedAt: Date.now() })
  }
  await assertOperationCurrent(context, isCurrent)
  await resumeWikiQueue({ expectedContextId: context.id })
}

export async function removeWikiSource(sourceKey: string, reason: 'deleted' | 'excluded' = 'deleted', expectedContextId?: string, knownStableId?: string | null) {
  if (!sourceKey.startsWith('article:')) return
  const isCurrent = captureWikiWorkspaceGuard()
  return serializeMutation(async () => {
    const context = await operationContext(isCurrent, expectedContextId)
    scanCache?.articles.delete(normalizeWikiScopeId(sourceKey.slice('article:'.length)))
    const stableId = knownStableId === undefined ? await getLocalWikiSourceStableId(sourceKey) : knownStableId
    const state = stableId ? await getWikiSourceState(context.id, stableId) : null
    if (state) await setSourceUnavailable(context, state, reason, isCurrent)
    if (isCurrent()) wakeWikiQueue()
  })
}

export async function moveWikiArticleSources(oldPath: string, newPath: string, isFolder = false, expectedContextId?: string) {
  const isCurrent = captureWikiWorkspaceGuard()
  const context = await operationContext(isCurrent, expectedContextId)
  const normalizedOld = normalizeWikiScopeId(oldPath)
  const normalizedNew = normalizeWikiScopeId(newPath)
  if (normalizedOld === normalizedNew) return
  const previousSettings = await getWikiSettings(context.id)
  for (const scope of previousSettings.scopes) {
    await assertOperationCurrent(context, isCurrent)
    if (!scope.enabled || (scope.kind !== 'article' && scope.kind !== 'article-folder')) continue
    if (scope.id !== normalizedOld && !(isFolder && scope.id.startsWith(`${normalizedOld}/`))) continue
    const destination = `${normalizedNew}${scope.id.slice(normalizedOld.length)}`
    await removeWikiScope(scope.key, context.id)
    await addWikiScope({ kind: scope.kind, id: destination, label: destination, effect: scope.effect }, context.id)
  }
  for (const state of await listWikiSourceStates(context.id)) {
    await assertOperationCurrent(context, isCurrent)
    if (state.sourceType !== 'article' || state.status === 'deleted') continue
    const path = state.source.locator.filePath || state.sourceKey.replace(/^article:/, '')
    if (path !== normalizedOld && !(isFolder && path.startsWith(`${normalizedOld}/`))) continue
    const destination = `${normalizedNew}${path.slice(normalizedOld.length)}`
    const previous = state.revisionId ? await getWikiRevision(context.id, state.revisionId) : null
    // Keep the old portable key as a tombstone, while reusing the actual compiled content at its new path.
    await removeWikiSource(state.sourceKey, 'deleted', context.id)
    await assertOperationCurrent(context, isCurrent)
    const document = await getWikiSourceDocument(`article:${destination}`)
    const settings = await getWikiSettings(context.id)
    if (document && previous && previous.source.contentHash === document.source.contentHash
      && isWikiSourceSelected(document.source, settings) && await isWikiSourceDocumentAllowed(document, context.id)) {
      await registerOriginalSource(document, context, isCurrent)
      const current = await getWikiSourceState(context.id, document.source.stableId)
      await assertOperationCurrent(context, isCurrent)
      const next: WikiSourceState = {
        contextId: context.id, stableId: document.source.stableId, sourceKey: document.source.sourceKey,
        sourceType: 'article', source: document.source, contentHash: document.source.contentHash,
        status: 'pending', revisionId: null, version: (current?.version ?? 0) + 1, updatedAt: Date.now(), error: null,
      }
      const inputHash = buildWikiSourceInputHash(document, settings, previous.generation)
      const revision = { ...previous, id: `${inputHash}:${previous.outputHash}`, inputHash,
        source: document.source, createdAt: Date.now() }
      // Keep the reusable result even if the move arrives mid-batch or the app closes.
      await upsertWikiSourceState({ ...next, revisionId: revision.id }, revision)
      try {
        const applied = await commitWikiSourceRevision(revision, [{
          id: `source:${wikiHash(document.source.stableId)}`, contextId: context.id, kind: 'source',
          title: document.source.title, aliases: [], body: revision.summary,
          sourceRefs: [wikiSourceWithEvidence(document.source, revision.contributions)],
          inputHash, outputHash: revision.outputHash, generation: revision.generation,
          updatedAt: Date.now(), status: 'ready', relatedPageIds: revision.contributions.map(item => `topic:${item.topicKey}`),
        }], next.version, isCurrent)
        if (applied) await scheduleWikiTopics(context.id, revision.contributions.map(item => item.topicKey), isCurrent)
      } catch (error) {
        if (!isWikiSyncIncomplete(error)) throw error
        await upsertWikiJob({ id: `source:${next.stableId}`, contextId: context.id, sourceKey: next.sourceKey,
          kind: 'source', inputHash, status: 'pending', stage: 'source', attempts: 0,
          readyAt: Date.now() + WIKI_SAVE_DELAY, updatedAt: Date.now(), error: null })
      }
    } else {
      await assertOperationCurrent(context, isCurrent)
      await enqueueWikiSource(`article:${destination}`, { immediate: true, expectedContextId: context.id })
    }
  }
  if (isCurrent()) wakeWikiQueue()
}
