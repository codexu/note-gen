import { BaseDirectory, exists, readFile, readTextFile, rename, writeTextFile } from '@tauri-apps/plugin-fs'
import { deleteMarkdownFileTool, readNoteFileSnapshot, updateMarkdownFileTool } from '@/lib/agent/tools/note-tools'
import {
  getCurrentEditorWorkspaceRoot, lockEditorPathsForMutation, markEditorPathMutation,
  prepareActiveEditorDeactivationDurably, prepareActiveEditorPathMutationDurably, runEditorPathWriteTransaction,
} from '@/lib/editor-deactivation'
import emitter, { type OrganizeAnchor } from '@/lib/emitter'
import { imageToken, type OrganizeRequest } from '@/lib/ai/organize'
import { stageWorkspaceImage } from '@/lib/image-handler'
import { ensureSafeWorkspaceRelativePath, getFilePathOptions, getWorkspacePath, isAbsoluteFsPath } from '@/lib/workspace'
import { getDesktopOnboardingWorkspaceIdentity } from '@/stores/desktop-onboarding'
import { readingKey, useEditorReadingStore } from '@/stores/editor-reading'
import useArticleStore from '@/stores/article'
import useSettingStore from '@/stores/setting'
import { sourcesMarkdown } from './organize-sources'

export type Target =
  | { mode: 'new'; folder: string }
  | { mode: 'append'; path: string; before: string }
  | { mode: 'cursor'; anchor: OrganizeAnchor }

export type Workspace = { identity: string; current: () => boolean }
export type Change = { path: string; before?: string; after: string; workspace: Workspace; pending?: boolean; refreshFailed?: boolean }

function conflict(): never {
  throw new Error('TARGET_CHANGED')
}

async function checkWorkspace(workspace: Workspace) {
  if (await getDesktopOnboardingWorkspaceIdentity() !== workspace.identity || !workspace.current()) {
    throw new Error('WORKSPACE_CHANGED')
  }
}

function isNotePath(path: string) {
  return /\.md$/i.test(path) && !isAbsoluteFsPath(path) && !path.includes('://') && !path.includes('\\')
    && !path.split('/').some(part => !part || part === '.' || part === '..')
}

// The picker and editor already return relative paths. The note tools strip one
// AppData prefix, even when a real subfolder happens to be named "article".
async function toolPath(path: string) {
  if (!isNotePath(path)) conflict()
  const input = path.startsWith('article/') && !(await getWorkspacePath()).isCustom ? `article/${path}` : path
  if (await ensureSafeWorkspaceRelativePath(input) !== path) conflict()
  return input
}

export function captureAnchor(): OrganizeAnchor | undefined {
  let anchor: OrganizeAnchor | undefined
  try {
    emitter.emit('editor-organize-anchor', value => {
      if (value.path === useArticleStore.getState().activeFilePath && isNotePath(value.path)) anchor = value
    })
  } catch {
    // An editor without a stable snapshot can still organize into a different note.
    return undefined
  }
  return anchor
}

function sameAnchor(expected: OrganizeAnchor) {
  const now = captureAnchor()
  return now && now.instance === expected.instance && now.path === expected.path && now.source === expected.source
    && now.position === expected.position && now.version === expected.version && now.markdown === expected.markdown
}

export async function captureAppend(path: string, workspace: Workspace): Promise<Target> {
  await checkWorkspace(workspace)
  const filePath = await toolPath(path)
  if (!await prepareActiveEditorPathMutationDurably(useArticleStore.getState().activeFilePath, [path])) conflict()
  const before = await readNoteFileSnapshot(filePath)
  await checkWorkspace(workspace)
  if (before === undefined) conflict()
  return { mode: 'append', path, before }
}

async function availablePath(folder: string, title: string) {
  const stem = title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 60).trim().replace(/[. ]+$/, '') || 'Note'
  for (let i = 0; ; i++) {
    const name = `${stem}${i ? `(${i})` : ''}.md`
    const path = folder ? `${folder}/${name}` : name
    await toolPath(path)
    const options = await getFilePathOptions(path)
    if (!await exists(options.path, { baseDir: options.baseDir })) return path
  }
}

function prepareMarkdown(body: string, lowerHeadings: boolean) {
  let fence = ''
  const markdown = body.split('\n').map(line => {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/)
    if (!fence && marker) fence = marker[1]
    else if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = ''
    return fence || !lowerHeadings ? line : line.replace(/^(#{1,5})\s/, '#$&')
  }).join('\n')
  // A stopped generation may end inside a code block. Keep the source link clickable.
  return fence ? `${markdown}\n${fence}` : markdown
}

async function withTarget<T>(path: string, workspace: Workspace, operation: () => Promise<T>) {
  await checkWorkspace(workspace)
  const root = await getCurrentEditorWorkspaceRoot()
  const release = lockEditorPathsForMutation([path], root)
  if (!release) conflict()
  try {
    if (!await prepareActiveEditorPathMutationDurably(useArticleStore.getState().activeFilePath, [path], root)) conflict()
    await checkWorkspace(workspace)
    if (useEditorReadingStore.getState().readOnlyFiles[readingKey(useSettingStore.getState().workspacePath, path)]) conflict()
    return await operation()
  } finally {
    release()
  }
}

async function insert(anchor: OrganizeAnchor, body: string, workspace: Workspace): Promise<Change> {
  if (!sameAnchor(anchor) || await readNoteFileSnapshot(await toolPath(anchor.path)) !== anchor.markdown) conflict()
  await checkWorkspace(workspace)
  // Tiptap inserts parsed blocks. Extra separators there become empty paragraphs.
  // Only the source editor needs explicit blank lines around the inserted text.
  let content = body
  if (anchor.source) {
    const left = anchor.markdown.slice(0, anchor.position)
    const right = anchor.markdown.slice(anchor.position)
    const prefix = !left || left.endsWith('\n\n') ? '' : left.endsWith('\n') ? '\n' : '\n\n'
    const suffix = !right || right.startsWith('\n\n') ? '' : right.startsWith('\n') ? '\n' : '\n\n'
    content = prefix + body + suffix
  }
  const after = await new Promise<string>((resolve, reject) => {
    let settled = false
    let applied: string | undefined
    const timer = setTimeout(() => {
      settled = true
      reject(new Error('TARGET_CHANGED'))
    }, 5000)
    emitter.emit('editor-insert', {
      filePath: anchor.path, position: anchor.position, content,
      requireEditable: true, expectedVersion: anchor.version, replaceSelection: false,
      isCancelled: () => settled || !workspace.current() || !sameAnchor(anchor),
      onApplied: markdown => { applied = markdown },
      resolve: () => {
        clearTimeout(timer)
        settled = true
        // Selection or flushing can fail after the document has already changed.
        if (applied !== undefined) resolve(applied)
        else reject(new Error('TARGET_CHANGED'))
      },
    })
  })
  return confirmInsertion({ path: anchor.path, before: anchor.markdown, after, workspace })
}

export async function confirmInsertion(change: Change): Promise<Change> {
  // Never replay an insertion if the editor applied it but its durable save failed.
  try {
    await checkWorkspace(change.workspace)
    const active = useArticleStore.getState().activeFilePath
    const flushed = await prepareActiveEditorPathMutationDurably(active, [change.path])
    if (!flushed || !change.after || change.before === change.after || await readNoteFileSnapshot(await toolPath(change.path)) !== change.after) {
      return { ...change, pending: true }
    }
    await checkWorkspace(change.workspace)
  } catch { return { ...change, pending: true } }
  return { ...change, pending: false }
}

async function createNote(path: string, body: string, workspace: Workspace, streaming = false): Promise<Change> {
  const { activeFilePath, activeTabId } = useArticleStore.getState()
  const options = await getFilePathOptions(path)
  await withTarget(path, workspace, async () => {
    await writeTextFile(options.path, body, { baseDir: options.baseDir, createNew: true })
  })

  // A failed refresh must not roll back assets or invite a second write.
  const change: Change = { path, after: body, workspace }
  try {
    await checkWorkspace(workspace)
    markEditorPathMutation(path)
    if (!streaming) emitter.emit('article-saved', { path, content: body, pluginChangeType: 'created' })
    const article = useArticleStore.getState()
    const inserted = article.insertLocalEntry(path, false)
    await article.ensurePathExpanded(path)
    if (!inserted && workspace.current()) await article.loadFileTree()
    const stillActive = () => workspace.current() && useArticleStore.getState().activeFilePath === activeFilePath
      && useArticleStore.getState().activeTabId === activeTabId
    if (stillActive() && await prepareActiveEditorDeactivationDurably(activeFilePath) && stillActive()) {
      const opening = article.setActiveFilePath(path, false, {
        createIfMissing: false, deactivationAlreadyPrepared: true, tabOpenMode: 'regular',
      })
      // Activation is synchronous, but persisting the tab state can finish after another tab is selected.
      if (useArticleStore.getState().activeFilePath !== path) change.refreshFailed = true
      await opening
    } else change.refreshFailed = true
  } catch {
    change.refreshFailed = true
  }
  return change
}

async function write(target: Target, path: string, body: string, workspace: Workspace): Promise<Change> {
  await checkWorkspace(workspace)
  const workspaceIdentity = workspace.identity
  if (target.mode === 'new') return createNote(path, body, workspace)
  return withTarget(path, workspace, async () => {
    if (target.mode === 'cursor') return insert(target.anchor, body, workspace)
    const before = target.before
    const after = `${before}${before ? '\n\n' : ''}${body}\n`
    const filePath = await toolPath(path)
    const result = await updateMarkdownFileTool.execute({ filePath, expectedContent: before, content: after, workspaceIdentity })
    if (!result.success && !result.data?.appliedChange) conflict()
    const change: Change = { path, before, after, workspace, refreshFailed: !result.success }
    try {
      if (workspace.current()) emitter.emit('article-saved', { path, content: after })
    } catch { change.refreshFailed = true }
    return change
  })
}

export async function saveDraft(
  draft: { text: string; request: OrganizeRequest }, target: Target, workspace: Workspace, sourcesLabel: string,
  stream?: OrganizeFile,
) {
  await checkWorkspace(workspace)
  const { request } = draft
  const title = draft.text.match(/^#{1,3}[ \t]+(.+)$/m)?.[1] || request.title || ''
  const path = stream?.path ?? (target.mode === 'new' ? await availablePath(target.folder, title)
    : target.mode === 'append' ? target.path : target.anchor.path)
  if (!isNotePath(path)) conflict()
  const staged: Awaited<ReturnType<typeof stageWorkspaceImage>>[] = []
  let body = draft.text.trim()
  let change: Change
  try {
    for (const [index, record] of request.records.entries()) {
      const asset = request.images.get(record.id)
      const token = `(${imageToken(index)})`
      if (!asset || !body.includes(token)) continue
      let url = asset
      if (!/^https?:\/\//i.test(asset)) {
        const bytes = await readFile(asset, { baseDir: BaseDirectory.AppData })
        const file = new File([new Uint8Array(bytes)], asset.split('/').pop() || 'image.png')
        const image = await stageWorkspaceImage(file, path, workspace.current)
        staged.push(image)
        url = image.markdownRelativePath
      }
      body = body.replaceAll(token, () => `(${url.replaceAll(' ', '%20').replaceAll('(', '%28').replaceAll(')', '%29')})`)
    }
    body = prepareMarkdown(body, target.mode !== 'new')
    const content = `${body}\n\n${sourcesMarkdown(request.records, sourcesLabel)}`
    change = stream ? await stream.commit(content, title) : await write(target, path, content, workspace)
  } catch (error) {
    await Promise.allSettled(staged.map(image => image.discard()))
    throw error
  }
  const commits = await Promise.allSettled(staged.map(image => image.commit()))
  if (commits.some(result => result.status === 'rejected')) change.refreshFailed = true
  return change
}

export async function undoSave(change: Change) {
  const { path, before, after, workspace } = change
  await withTarget(path, workspace, async () => {
    const filePath = await toolPath(path)
    const params = { filePath, expectedContent: after, workspaceIdentity: workspace.identity }
    if (before === undefined && await readNoteFileSnapshot(filePath) !== after) conflict()
    const result = before === undefined
      ? await deleteMarkdownFileTool.execute(params)
      : await updateMarkdownFileTool.execute({ ...params, content: before })
    if (result.data?.alreadyAbsent || !result.success) conflict()
    if (before !== undefined && workspace.current()) emitter.emit('article-saved', { path, content: before })
  })
}

export type OrganizeFile = Awaited<ReturnType<typeof openOrganizeFile>>

// The file is real from the first token. The editor receives only snapshots
// already on disk, so its next manual save has the correct conflict baseline.
export async function openOrganizeFile(
  folder: string, title: string, fallback: string, workspace: Workspace, job: AbortController,
) {
  await checkWorkspace(workspace)
  const path = await availablePath(folder, title || fallback)
  const options = await getFilePathOptions(path)
  const root = await getCurrentEditorWorkspaceRoot()
  const article = useArticleStore.getState()
  if (article.aiGeneratingFilePath || !await prepareActiveEditorDeactivationDurably(article.activeFilePath)) conflict()
  job.signal.throwIfAborted()
  if (!workspace.current() || useArticleStore.getState().aiGeneratingFilePath
    || useArticleStore.getState().activeFilePath !== article.activeFilePath) conflict()
  const stop = () => job.abort()
  const change: Change = { path, after: '', workspace }
  let created = false
  let finished = false
  let committed = false
  let latest = ''
  let failure: unknown
  let timer: ReturnType<typeof setTimeout> | undefined
  let writing: Promise<void> | undefined

  function release() {
    if (useArticleStore.getState().aiTerminateFn === stop) {
      useArticleStore.setState({ aiGeneratingFilePath: null, aiGenerationContent: '', aiTerminateFn: null, aiGenerationStatus: '' })
    }
  }

  async function persist(content: string) {
    if (content === change.after) return
    const ok = await runEditorPathWriteTransaction(path, async ({ hasQueuedSave }) => {
      await checkWorkspace(workspace)
      const disk = await readTextFile(options.path, { baseDir: options.baseDir })
      if (disk !== change.after || hasQueuedSave() || !workspace.current()
        || useArticleStore.getState().aiTerminateFn !== stop
        || useEditorReadingStore.getState().readOnlyFiles[readingKey(useSettingStore.getState().workspacePath, path)]) return false
      markEditorPathMutation(path, root)
      await writeTextFile(options.path, content, { baseDir: options.baseDir, create: false })
      change.after = content
      markEditorPathMutation(path, root)
      if (workspace.current()) {
        useArticleStore.setState(state => state.activeFilePath === path
          ? { aiGenerationContent: content, currentArticle: content }
          : { aiGenerationContent: content })
        emitter.emit('sync-content-updated', { path, content, workspaceRoot: root })
      }
      return true
    }, root)
    if (!ok) conflict()
  }

  // Coalesce full snapshots and keep at most one disk transaction in flight.
  function update(content: string) {
    if (finished || job.signal.aborted) return
    latest = content
    if (timer || writing || latest === change.after) return
    timer = setTimeout(() => {
      timer = undefined
      writing = persist(latest).catch(error => {
        failure = error
        stop()
      }).finally(() => {
        writing = undefined
        if (!finished && latest !== change.after) update(latest)
      })
    }, !change.after ? 0 : content.length > 50000 ? 800 : 220)
  }

  async function drain() {
    finished = true
    clearTimeout(timer)
    await writing
    if (failure) throw failure
  }

  async function commit(content: string, heading: string) {
    await drain()
    job.signal.throwIfAborted()
    await persist(content)
    committed = true
    // A rename or tree refresh failure must never replay a successful write.
    try {
      if (!title && heading && workspace.current()) {
        const next = await availablePath(folder, heading)
        const destination = await getFilePathOptions(next)
        const moved = await withTarget(next, workspace, () =>
          runEditorPathWriteTransaction(path, async ({ hasQueuedSave }) => {
            await checkWorkspace(workspace)
            if (await readTextFile(options.path, { baseDir: options.baseDir }) !== content
              || await exists(destination.path, { baseDir: destination.baseDir })
              || !workspace.current() || hasQueuedSave() || useArticleStore.getState().aiTerminateFn !== stop) return false
            await rename(options.path, destination.path, {
              oldPathBaseDir: options.baseDir, newPathBaseDir: destination.baseDir,
            })
            change.path = next
            return true
          }, root))
        if (!moved) change.refreshFailed = true
        if (moved && workspace.current()) {
          markEditorPathMutation(next, root)
          useArticleStore.setState({ aiGeneratingFilePath: next })
          await article.syncOpenTabsForPathChange(path, next, false)
          if (workspace.current() && !article.moveLocalEntry(path, next)) await article.loadFileTree()
        }
      }
    } catch { change.refreshFailed = true }
    return change
  }

  async function close(interrupted?: { request: OrganizeRequest; sourcesLabel: string }) {
    try {
      await drain()
      if (!committed && workspace.current()) {
        let partial = latest.trim()
        if (partial && interrupted) {
          // Images are staged only on completion. Preserve their descriptions
          // and a route back to the originals if the stream was stopped.
          const body = partial.replace(/!\[([^\]\n]*)\]\(#notegen-image-\d+\)/g, '$1')
          const sources = sourcesMarkdown(interrupted.request.records, interrupted.sourcesLabel)
          partial = `${prepareMarkdown(body, false)}\n\n${sources}`
        }
        await persist(partial)
      }
      if (created && change.after && workspace.current()) {
        emitter.emit('article-saved', { path: change.path, content: change.after, pluginChangeType: 'created' })
      }
    } finally {
      release()
      if (created && !change.after && workspace.current()) await undoSave(change)
    }
  }

  useArticleStore.setState({ aiGeneratingFilePath: path, aiGenerationContent: '', aiTerminateFn: stop })
  try {
    const opened = await createNote(path, '', workspace, true)
    created = true
    if (opened.refreshFailed) conflict()
    await checkWorkspace(workspace)
    job.signal.throwIfAborted()
    return { path, update, commit, close }
  } catch (error) {
    await close()
    throw error
  }
}
