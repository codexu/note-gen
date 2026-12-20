'use client'

import { scheduleInitialLoad } from '@/lib/schedule-initial-load'
import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { getGiteaConnection, getGiteaEndpoint } from '@/lib/sync/gitea-connection'
import { History, ExternalLink, RotateCcw } from 'lucide-react'
import { useLayoutEffect, useCallback, useEffect, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { cn } from '@/lib/utils'
import useArticleStore from '@/stores/article'
import useSettingStore from '@/stores/setting'
import { Editor } from '@tiptap/react'
import { Store } from '@tauri-apps/plugin-store'
import { getSyncRepoName } from '@/lib/sync/repo-utils'
import { getFileCommits as getGithubFileCommits, getFiles as getGithubFiles } from '@/lib/sync/github'
import { getFileCommits as getGiteeFileCommits, getFiles as getGiteeFiles } from '@/lib/sync/gitee'
import { getFileCommits as getGitlabFileCommits, getFileContent as getGitlabFileContent } from '@/lib/sync/gitlab'
import {
  checkSyncRepoState as checkGiteaRepoState,
  getFileCommits as getGiteaFileCommits,
  getFileContentFromCommit as getGiteaFileContentFromCommit,
} from '@/lib/sync/gitea'
import { decodeSyncText } from '@/lib/sync/file-content'
import { buildRepoContentPath, decodeBase64ToBytes } from '@/lib/sync/remote-file'
import { readTextFile } from '@tauri-apps/plugin-fs'
import { getFilePathOptions } from '@/lib/workspace'
import { replaceSyncSnapshot } from '@/lib/sync/guarded-local-write'
import { saveNoteCopy } from '@/lib/sync/note-copy'
import { getFileSyncProofKey } from '@/lib/sync/file-sync-proof'
import { getCurrentEditorWorkspaceRoot, prepareActiveEditorDeactivationDurably, runEditorPathWriteTransaction, markEditorPathMutation } from '@/lib/editor-deactivation'
import { SyncContentComparison } from '@/components/sync-content-comparison'
import { Button } from '@/components/ui/button'
import emitter from '@/lib/emitter'
import { updateFileRestoreTime } from '@/lib/sync/conflict-resolution'
import { toast } from '@/hooks/use-toast'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle, DrawerTrigger } from '@/components/ui/drawer'
import { isMobileDevice } from '@/lib/check'

interface CommitEntry {
  sha?: string
  id?: string
  message?: string
  committed_date?: string
  created_at?: string
  author_name?: string
  author?: { name?: string; full_name?: string }
  commit?: { message?: string; author?: { name?: string; date?: string } }
}

interface CommitInfo {
  sha: string
  fullSha?: string // 完整 SHA，用于恢复功能
  message: string
  author: string
  date: Date
  url: string
}

type SyncProvider = 'github' | 'gitee' | 'gitlab' | 'gitea'

interface HistorySheetProps {
  editor: Editor
  getMarkdown?: () => string
  prepareExternalAction?: () => boolean
  onMarkdownChange?: (markdown: string) => void
}

export function HistorySheet({ editor, getMarkdown, prepareExternalAction, onMarkdownChange }: HistorySheetProps) {
  const t = useTranslations('syncOverview')
  const activeFilePath = useArticleStore(state => state.activeFilePath)
  const flushPendingArticleSave = useArticleStore(state => state.flushPendingArticleSave)
  const primaryBackupMethod = useSettingStore(state => state.primaryBackupMethod)
  const a = useTranslations('syncOverview.activity')
  const workspace = useSettingStore(state => state.workspacePath)
  const [isOpen, setIsOpen] = useState(false)
  const [preview, setPreview] = useState<{ content: string; local: string; sha: string; scope: string } | null>(null)
  const request = useRef(0)
  const busy = useRef(false)
  const read = useRef(() => getMarkdown?.() ?? editor.getMarkdown())
  useLayoutEffect(() => {
    read.current = () => getMarkdown?.() ?? editor.getMarkdown()
  })
  const [applying, setApplying] = useState(false)
  const historyScope = useRef<string | null>(null)
  const current = useCallback((token: number) => request.current === token && !editor.isDestroyed
    && useArticleStore.getState().activeFilePath === activeFilePath
    && useSettingStore.getState().workspacePath === workspace
    && useSettingStore.getState().primaryBackupMethod === primaryBackupMethod,
  [activeFilePath, workspace, primaryBackupMethod, editor])
  const [history, setHistory] = useState<CommitInfo[]>([])
  const [isLoading, setIsLoading] = useState(false)
  const [restoringSha, setRestoringSha] = useState<string | null>(null)
  const [provider, setProvider] = useState<SyncProvider | null>(null)
  const [repoInfo, setRepoInfo] = useState<{ username?: string; projectId?: string; baseUrl?: string; repo?: string; branch?: string; giteaRevision?: string }>({})
  const isMobile = isMobileDevice()

  // Get the sync provider
  const getProvider = useCallback(async (): Promise<SyncProvider | null> => {
    try {
      const store = await Store.load('store.json')
      const provider = await store.get<string>('primaryBackupMethod')
      if (provider === 'github' || provider === 'gitee' || provider === 'gitlab' || provider === 'gitea') {
        return provider
      }
      return null
    } catch {
      return null
    }
  }, [])

  // Load history
  const loadHistory = useCallback(async () => {
    if (!activeFilePath) return

    const token = ++request.current
    setIsLoading(true)
    setHistory([])
    try {
      const scope = await getFileSyncProofKey(activeFilePath, primaryBackupMethod)
      if (!scope || !current(token)) return
      const provider = await getProvider()
      if (!provider) return

      const gitea = provider === 'gitea' ? await getGiteaConnection() : undefined
      const repo = await getSyncRepoName(provider)
      let commits: CommitEntry[] = []
      let giteaBranch: string | undefined

      switch (provider) {
        case 'github': {
          const result = await getGithubFileCommits({ path: activeFilePath, repo })
          commits = (Array.isArray(result) ? result : []) as CommitEntry[]
          break
        }
        case 'gitee': {
          const result = await getGiteeFileCommits({ path: activeFilePath, repo })
          commits = (Array.isArray(result) ? result : []) as CommitEntry[]
          break
        }
        case 'gitlab': {
          const result = await getGitlabFileCommits({ path: activeFilePath, repo })
          // GitLab 返回 { data } 对象，需要从中提取数组
          commits = (result && result.data) ? result.data : []
          break
        }
        case 'gitea': {
          const [result, repository] = await Promise.all([
            getGiteaFileCommits({ path: activeFilePath, repo, expectedRevision: gitea?.revision }),
            checkGiteaRepoState(repo, gitea?.revision).catch(() => null),
          ])
          // Gitea 返回 { data } 对象，需要从中提取数组
          commits = (result && result.data) ? result.data : []
          if (typeof repository?.default_branch === 'string') giteaBranch = repository.default_branch.trim()
          break
        }
      }

      const store = await Store.load('store.json')
      let githubUsername: string | undefined
      let giteeUsername: string | undefined
      let gitlabProjectId: string | undefined
      let giteaUsername: string | undefined
      let giteaBaseUrl: string | undefined

      switch (provider) {
        case 'github':
          githubUsername = await store.get('githubUsername')
          break
        case 'gitee':
          giteeUsername = await store.get('giteeUsername')
          break
        case 'gitlab':
          gitlabProjectId = await store.get<string>(`gitlab_${repo}_project_id`)
          break
        case 'gitea':
          if (!gitea || (await getGiteaConnection()).revision !== gitea.revision) return
          giteaUsername = gitea.username
          giteaBaseUrl = getGiteaEndpoint(gitea) ?? undefined
          break
      }

      const getCommitUrl = (sha: string): string => {
        switch (provider) {
          case 'github':
            return `https://github.com/${githubUsername}/${repo}/commit/${sha}`
          case 'gitee':
            return `https://gitee.com/${giteeUsername}/${repo}/commit/${sha}`
          case 'gitlab':
            return `https://gitlab.com/${gitlabProjectId?.split('/').pop()}/-/commit/${sha}`
          case 'gitea':
            return `${giteaBaseUrl}/${giteaUsername}/${repo}/commit/${sha}`
          default:
            return ''
        }
      }

      const historyData = commits.slice(0, 10).map(commit => {
        const sha = commit.sha || commit.id || ''
        return {
          sha: sha.slice(0, 7),
          fullSha: sha, // 保存完整 SHA，用于恢复功能
          message: commit.commit?.message || commit.message || 'No message',
          author: commit.commit?.author?.name || commit.author?.name || commit.author?.full_name || commit.author_name || 'Unknown',
          date: new Date(commit.commit?.author?.date || commit.created_at || commit.committed_date || Date.now()),
          url: getCommitUrl(sha)
        }
      })

      if (!current(token) || scope !== await getFileSyncProofKey(activeFilePath, primaryBackupMethod) || !current(token)) return
      historyScope.current = scope
      setHistory(historyData)
      setProvider(provider)
      setRepoInfo({
        username: provider === 'github' ? githubUsername : provider === 'gitee' ? giteeUsername : provider === 'gitea' ? giteaUsername : undefined,
        projectId: provider === 'gitlab' ? gitlabProjectId : undefined,
        baseUrl: provider === 'gitea' ? giteaBaseUrl : undefined,
        branch: giteaBranch,
        giteaRevision: gitea?.revision,
        repo
      })
    } catch (error) {
      console.error('Failed to load history:', error)
      if (current(token)) toast({
        title: a('historyFailed'),
        variant: 'destructive'
      })
    } finally {
      if (current(token)) setIsLoading(false)
    }
  }, [a, activeFilePath, current, getProvider, primaryBackupMethod])

  const previewVersion = useCallback(async (commitSha: string) => {
    if (!activeFilePath || restoringSha) return
    if (prepareExternalAction && !prepareExternalAction()) return

    const token = ++request.current
    setRestoringSha(commitSha)
    try {
      const provider = await getProvider()
      if (!provider) return

      const repo = await getSyncRepoName(provider)
      if (!/^[a-f0-9]{40,64}$/i.test(commitSha)) throw new Error(a('unreadable'))
      let content: string | undefined
      const decode = (base64: string) => decodeSyncText(activeFilePath, decodeBase64ToBytes(base64))

      switch (provider) {
        case 'github': {
          const fileInfo = await getGithubFiles({ path: activeFilePath, repo, ref: commitSha })
          if (typeof fileInfo?.content === 'string') {
            content = decode(fileInfo.content)
          }
          break
        }
        case 'gitee': {
          const fileInfo = await getGiteeFiles({ path: activeFilePath, repo, ref: commitSha })
          if (typeof fileInfo?.content === 'string') {
            // Gitee 也是 base64 编码
            content = decode(fileInfo.content)
          }
          break
        }
        case 'gitlab': {
          try {
            const fileInfo = await getGitlabFileContent({ path: activeFilePath, ref: commitSha, repo })
            if (typeof fileInfo?.content === 'string') {
              // GitLab 返回的是 base64 编码内容，需要解码
              content = decode(fileInfo.content)
            }
          } catch (e) {
            console.error('[HistorySheet] GitLab 获取内容失败:', e)
          }
          break
        }
        case 'gitea': {
          try {
            // 使用 getFileContentFromCommit 通过 Git tree API 获取特定 commit 的文件内容
            const fileInfo = await getGiteaFileContentFromCommit({ path: activeFilePath, ref: commitSha, repo, expectedRevision: repoInfo.giteaRevision })
            if (fileInfo && typeof fileInfo.content === 'string') {
              // Gitea 返回的是 base64 编码内容，需要解码
              content = decode(fileInfo.content)
            }
          } catch (e) {
            console.error('[HistorySheet] Gitea 获取内容失败:', e)
          }
          break
        }
      }

      const scope = await getFileSyncProofKey(activeFilePath, primaryBackupMethod)
      if (!current(token)) return
      if (content === undefined || !scope || historyScope.current !== scope) throw new Error(a('unreadable'))
      setPreview({ content, sha: commitSha, local: read.current(), scope })
    } catch (error) {
      if (current(token)) toast({ title: a('historyFailed'), description: String(error), variant: 'destructive' })
    } finally {
      if (current(token)) setRestoringSha(null)
    }
  }, [activeFilePath, restoringSha, getProvider, prepareExternalAction, repoInfo.giteaRevision, primaryBackupMethod, current, a])

  const applyVersion = async (asCopy: boolean) => {
    if (!preview || !activeFilePath || busy.current || (prepareExternalAction && !prepareExternalAction())) return
    const token = request.current
    const path = activeFilePath
    const stable = () => current(token) && read.current() === preview.local
    const assertStable = async () => {
      if (preview.scope !== await getFileSyncProofKey(path, primaryBackupMethod) || !stable()) throw new Error(a('changed'))
    }
    busy.current = true
    setApplying(true)
    try {
      await assertStable()
      if (asCopy) {
        const copy = await saveNoteCopy(path, preview.content, preview.sha.slice(0, 7), stable)
        await assertStable()
        emitter.emit('article-saved', { path: copy, content: preview.content })
        toast({ title: a('copied', { path: copy }) })
      } else {
        if (!await prepareActiveEditorDeactivationDurably(path)) return
        await flushPendingArticleSave(path)
        const options = await getFilePathOptions(path)
        const root = await getCurrentEditorWorkspaceRoot()
        const fs = { baseDir: options.baseDir }
        await assertStable()
        if (await readTextFile(options.path, fs) !== preview.local) throw new Error(a('changed'))
        const copy = await saveNoteCopy(path, preview.local, a('backup'), stable)
        const saved = await runEditorPathWriteTransaction(path, async ({ hasQueuedSave }) => {
          await assertStable()
          if (await readTextFile(options.path, fs) !== preview.local || !stable() || hasQueuedSave()) return false
          markEditorPathMutation(path)
          await replaceSyncSnapshot(root, path, preview.local, preview.content, () => stable() && !hasQueuedSave())
          if (!stable() || hasQueuedSave()) {
            await replaceSyncSnapshot(root, path, preview.content, preview.local, () => true)
            return false
          }
          if (onMarkdownChange) onMarkdownChange(preview.content)
          else editor.commands.setContent(preview.content, { contentType: 'markdown' })
          return true
        }, root)
        if (!saved || !current(token)) throw new Error(a('changed'))
        emitter.emit('article-saved', { path, content: preview.content })
        await updateFileRestoreTime(path).catch(error => console.warn('Unable to record restore time', error))
        if (!current(token)) return
        toast({ title: a('restored'), description: a('copied', { path: copy }) })
      }
      setIsOpen(false)
    } catch (error) {
      if (current(token)) toast({ title: a('historyFailed'), description: String(error), variant: 'destructive' })
    } finally {
      busy.current = false
      setApplying(false)
    }
  }

  useEffect(() => {
    if (isOpen) return scheduleInitialLoad(loadHistory)
    return () => { request.current++ }
  }, [isOpen, loadHistory])
  if (useInputsChanged([isOpen, activeFilePath, workspace, primaryBackupMethod])) {
    setPreview(null)
    setRestoringSha(null)
  }

  const supportsHistory = primaryBackupMethod === 'github'
    || primaryBackupMethod === 'gitee'
    || primaryBackupMethod === 'gitlab'
    || primaryBackupMethod === 'gitea'

  if (!activeFilePath || !supportsHistory) return null

  const trigger = (
    <button
      className={cn(
        'flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-[hsl(var(--muted))]',
        isOpen && 'bg-[hsl(var(--muted))]'
      )}
      title={t('historyVersions')}
    >
      <History size={14} />
      <span className="text-xs">{t('historyVersions')}</span>
    </button>
  )

  const content = preview ? (
    <div className="min-h-0 space-y-3 overflow-auto">
      <SyncContentComparison localContent={preview.local} remoteContent={preview.content}
        localLabel={a('local')} remoteLabel={preview.sha.slice(0, 7)} />
      <p className="text-xs text-muted-foreground">{a('restoreHint')}</p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" size="sm" disabled={applying} onClick={() => setPreview(null)}>{a('back')}</Button>
        <Button variant="outline" size="sm" disabled={applying} onClick={() => void applyVersion(true)}>{a('saveCopy')}</Button>
        <Button size="sm" disabled={applying} onClick={() => void applyVersion(false)}>{a('restore')}</Button>
      </div>
    </div>
  ) : (
    <>
      <div className="flex items-center justify-between mb-2">
        <div className="font-semibold text-sm">{t('historyVersions')}</div>
        {activeFilePath && provider && repoInfo.repo && (provider !== 'gitea' || repoInfo.branch) && (
          <a
            href={(() => {
              switch (provider) {
                case 'github': return `https://github.com/${repoInfo.username}/${repoInfo.repo}/blob/main/${activeFilePath}`
                case 'gitee': return `https://gitee.com/${repoInfo.username}/${repoInfo.repo}/blob/master/${activeFilePath}`
                case 'gitlab': return `https://gitlab.com/${repoInfo.projectId?.split('/').pop()}/-/blob/main/${activeFilePath}`
                case 'gitea': {
                  const baseUrl = repoInfo.baseUrl
                  const branch = buildRepoContentPath({ path: repoInfo.branch })
                  const path = buildRepoContentPath({ path: activeFilePath })
                  return `${baseUrl}/${repoInfo.username}/${repoInfo.repo}/src/branch/${branch}/${path}`
                }
                default: return '#'
              }
            })()}
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs text-muted-foreground hover:text-primary inline-flex items-center gap-1"
            title={a('openRepo')}
          >
            <ExternalLink size={10} />
            <span className="truncate max-w-30">{activeFilePath.split('/').pop()}</span>
          </a>
        )}
      </div>
      <div className="flex-1 overflow-y-auto pr-1">
        {isLoading ? (
          <div className="flex items-center justify-center py-8 text-muted-foreground">
            {a('loading')}
          </div>
        ) : history.length === 0 ? (
          <div className="py-8 text-center text-muted-foreground">
            {a('emptyHistory')}
          </div>
        ) : (
          <ul className="space-y-2">
            {history.map((commit, index) => (
              <li
                key={commit.sha + index}
                className="p-2 border rounded hover:bg-muted/50 transition-colors"
              >
                <div className="flex items-center justify-between mb-1">
                  <a
                    href={commit.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs font-mono text-muted-foreground hover:text-primary inline-flex items-center gap-1"
                  >
                    {commit.sha}
                    <ExternalLink size={10} />
                  </a>
                  <span className="text-xs text-muted-foreground">
                    {commit.date.toLocaleString()}
                  </span>
                </div>
                <p className="text-sm truncate" title={commit.message}>
                  {commit.message}
                </p>
                <div className="flex items-center justify-between mt-2">
                  <p className="text-xs text-muted-foreground">
                    {commit.author}
                  </p>
                  <button
                    onClick={() => previewVersion(commit.fullSha || commit.sha)}
                    disabled={!!restoringSha}
                    className={cn(
                      'text-xs text-blue-500 hover:text-blue-600 inline-flex items-center gap-1',
                      restoringSha === commit.fullSha && 'opacity-50'
                    )}
                    title={a('preview')}
                  >
                    <RotateCcw size={12} />
                    {restoringSha === (commit.fullSha || commit.sha) ? '…' : a('preview')}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  )

  if (isMobile) {
    return (
      <Drawer open={isOpen} onOpenChange={open => { if (!busy.current) setIsOpen(open) }}>
        <DrawerTrigger asChild>
          {trigger}
        </DrawerTrigger>
        <DrawerContent className="max-h-[80vh] rounded-t-[24px]">
          <DrawerHeader className="pb-2">
            <DrawerTitle>{t('historyVersions')}</DrawerTitle>
          </DrawerHeader>
          <div className="flex min-h-0 flex-1 flex-col px-4 pb-4 overflow-hidden">
            {content}
          </div>
        </DrawerContent>
      </Drawer>
    )
  }

  return (
    <Popover open={isOpen} onOpenChange={open => { if (!busy.current) setIsOpen(open) }}>
      <PopoverTrigger asChild>
        {trigger}
      </PopoverTrigger>
      <PopoverContent align="end" side="top" className={cn('flex max-h-[80dvh] max-w-[calc(100vw-2rem)] flex-col overflow-hidden', preview ? 'w-[48rem]' : 'w-90')}>
        {content}
      </PopoverContent>
    </Popover>
  )
}

export default HistorySheet
