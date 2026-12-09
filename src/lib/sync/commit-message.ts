import { ensureWikiWorkspaceRelativePath, isWikiFolderPath } from '@/lib/wiki/path'

export const WIKI_SYNC_COMMIT_MESSAGE = 'sync wiki'

/** A managed page keeps its identity when the user moves it out of Wiki/. */
export function isWikiSyncFile(path: string, content: string | Uint8Array): boolean {
  if (isWikiFolderPath(path)) return true
  if (!/\.md$/i.test(path)) return false
  // Ordinary notes do not need a second full UTF-8 decode for their commit message.
  if (content instanceof Uint8Array && !new TextDecoder().decode(content.subarray(0, 8)).startsWith('---')) return false
  const text = typeof content === 'string' ? content : new TextDecoder().decode(content)
  const header = /^(?:\uFEFF)?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1]
  return Boolean(header && /^notegen-wiki-(?:data|backup):/m.test(header)
    && /^notegen-wiki-origin:[ \t]*"(?:index|(?:source|topic):[a-f0-9]{64})"[ \t]*\r?$/m.test(header))
}

export function getGitUploadCommitMessage(path: string, content: string | Uint8Array, fallback: string) {
  return isWikiSyncFile(path, content) ? WIKI_SYNC_COMMIT_MESSAGE : fallback
}

type DeletedGitFile = { platform: 'github' | 'gitee' | 'gitlab' | 'gitea'; repo: string; sha: string }

/** Moves and deletes have no upload body. Remote-only deletes can still identify the exact Git blob. */
export async function getWikiPathCommitMessage(path: string, remote?: DeletedGitFile): Promise<string | undefined> {
  if (isWikiFolderPath(path)) return WIKI_SYNC_COMMIT_MESSAGE
  if (!/\.md$/i.test(path) || path.split('/').some(part => part.startsWith('.'))) return
  try { ensureWikiWorkspaceRelativePath(path) } catch { return }
  try {
    const [{ getFilePathOptions }, { lstat, readFile }] = await Promise.all([
      import('@/lib/workspace'), import('@tauri-apps/plugin-fs'),
    ])
    const file = await getFilePathOptions(path)
    const options = { baseDir: file.baseDir }
    const info = await lstat(file.path, options)
    if (info.isFile && !info.isSymlink) {
      return isWikiSyncFile(path, await readFile(file.path, options)) ? WIKI_SYNC_COMMIT_MESSAGE : undefined
    }
  } catch { /* A remote-only file can have no readable local copy. */ }
  if (!remote) return
  try {
    const { getOptionalSyncRepoName } = await import('./repo-utils')
    if (remote.repo !== await getOptionalSyncRepoName(remote.platform)) return
    const { downloadRemoteBytesWithVersion } = await import('./remote-library')
    const { gitBlobVersion } = await import('./remote-content-cache')
    const { content } = await downloadRemoteBytesWithVersion(path, 'workspace', remote.platform)
    if (isWikiSyncFile(path, content) && await gitBlobVersion(content, remote.sha.length) === remote.sha.toLowerCase()) {
      return WIKI_SYNC_COMMIT_MESSAGE
    }
  } catch { /* A best-effort message lookup must not block a version-guarded deletion. */ }
}

export async function getGitMoveCommitMessage(source: string, target: string, localTarget: string): Promise<string> {
  if (isWikiFolderPath(source) || isWikiFolderPath(target)) return WIKI_SYNC_COMMIT_MESSAGE
  return await getWikiPathCommitMessage(localTarget) ?? `Move ${source} to ${target}`
}

export function buildSyncCommitMessage(path: string) {
  if (isWikiFolderPath(path)) return WIKI_SYNC_COMMIT_MESSAGE
  const filename = path.split('/').filter(Boolean).pop() || path || 'file'
  return `Update ${filename}`.slice(0, 72)
}

export async function generateGitSyncCommitMessage(path: string, content: string) {
  if (isWikiSyncFile(path, content)) return WIKI_SYNC_COMMIT_MESSAGE
  const fallback = buildSyncCommitMessage(path)
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
  const timeoutId = controller
    ? setTimeout(() => controller.abort(), 4000)
    : null

  try {
    const { createOpenAIClient, getEditorAISettings, withEditorFastAiRequestOptions } = await import('@/lib/ai/utils')
    const aiConfig = await getEditorAISettings()
    if (!aiConfig?.baseURL || !aiConfig?.model) {
      return fallback
    }

    const openai = await createOpenAIClient(aiConfig)
    const completion = await openai.chat.completions.create(withEditorFastAiRequestOptions({
      model: aiConfig.model,
      messages: [
        {
          role: 'system',
          content: 'Generate one concise Git commit message. Output only the final message. Never output thinking, reasoning, analysis, or <think> tags.',
        },
        {
          role: 'user',
          content: `File: ${path}\n\nContent:\n${content.slice(0, 600)}${content.length > 600 ? '\n...' : ''}`,
        },
      ],
      temperature: 0.2,
      top_p: 1,
      max_tokens: 32,
    }, aiConfig), controller ? { signal: controller.signal } : undefined)

    const message = completion.choices[0]?.message.content?.trim()
    return message ? message.replace(/\s+/g, ' ').slice(0, 72) : fallback
  } catch {
    return fallback
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId)
    }
  }
}
