import { openPath } from '@tauri-apps/plugin-opener'
import { appDataDir, join } from '@tauri-apps/api/path'
import { getFilePathOptions, getWorkspacePath, isAbsoluteFsPath } from '@/lib/workspace'
import { isRecordTabPath } from '@/app/core/main/mark/mark-record-tab'
import { getFileManagerDragPath, hasFileManagerDragData } from '@/app/core/main/file/file-dnd'

const INTERNAL_TEXT_FILE_PATH_RE = /\.(?:md|txt|markdown|py|js|ts|jsx|tsx|css|scss|less|html|xml|json|yaml|yml|sh|bash|java|c|cpp|h|go|rs|sql|rb|php|vue|svelte|astro|toml|ini|conf|cfg|gitignore|env|example|template)$/i
export const INTERNAL_IMAGE_FILE_PATH_RE = /\.(?:jpg|jpeg|png|gif|bmp|webp|svg)$/i
const WINDOWS_ABSOLUTE_PATH_RE = /^[a-zA-Z]:[\\/]/

type DroppedFileWithPath = File & {
  path?: string
  webkitRelativePath?: string
}

type DroppedFileLink = {
  label: string
  path: string
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

export function getLinkProtocol(href: string): string | null {
  if (WINDOWS_ABSOLUTE_PATH_RE.test(href)) {
    return null
  }

  return href.match(/^([a-z][a-z0-9+.-]*):/i)?.[1].toLowerCase() ?? null
}

function stripLocalLinkFragment(href: string): string {
  const hashIndex = href.indexOf('#')
  return hashIndex >= 0 ? href.slice(0, hashIndex) : href
}

export function normalizeLocalFilePath(path: string): string {
  const normalized = path.trim().replace(/\\/g, '/')
  const hasUncPrefix = normalized.startsWith('//')
  const hasLeadingSlash = normalized.startsWith('/')
  const segments: string[] = []

  normalized.split('/').forEach((segment) => {
    if (!segment || segment === '.') {
      return
    }

    if (segment === '..') {
      if (segments.length > 0 && segments[segments.length - 1] !== '..') {
        segments.pop()
      } else if (!hasLeadingSlash) {
        segments.push(segment)
      }
      return
    }

    segments.push(segment)
  })

  const normalizedPath = segments.join('/')
  if (hasUncPrefix) {
    return `//${normalizedPath}`
  }

  return hasLeadingSlash ? `/${normalizedPath}` : normalizedPath
}

export function getFilePathFromFileUrl(href: string): string {
  try {
    const url = new URL(href)
    let pathname = safeDecodeURIComponent(url.pathname)

    if (url.hostname && url.hostname !== 'localhost') {
      pathname = `//${url.hostname}${pathname}`
    }

    if (pathname.startsWith('/') && WINDOWS_ABSOLUTE_PATH_RE.test(pathname.slice(1))) {
      return pathname.slice(1)
    }

    return pathname
  } catch {
    const withoutProtocol = href.replace(/^file:\/\//i, '')
    return safeDecodeURIComponent(stripLocalLinkFragment(withoutProtocol))
  }
}

function getPathName(path: string): string {
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '')
  return normalized.split('/').filter(Boolean).pop() || normalized || path
}

function normalizeWorkspacePathSegments(path: string): string[] {
  const normalized = path
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.?\//, '')
    .replace(/\/+/g, '/')

  if (!normalized) {
    return []
  }

  const segments: string[] = []

  normalized.split('/').forEach((segment) => {
    if (!segment || segment === '.') {
      return
    }

    if (segment === '..') {
      if (segments.length > 0) {
        segments.pop()
      }
      return
    }

    segments.push(segment)
  })

  return segments
}

function toMarkdownRelativePath(currentFilePath: string, targetWorkspacePath: string): string {
  const currentSegments = normalizeWorkspacePathSegments(currentFilePath)
  const currentDirSegments = currentSegments.slice(0, -1)
  const targetSegments = normalizeWorkspacePathSegments(targetWorkspacePath)

  let commonPrefixLength = 0
  while (
    commonPrefixLength < currentDirSegments.length &&
    commonPrefixLength < targetSegments.length &&
    currentDirSegments[commonPrefixLength] === targetSegments[commonPrefixLength]
  ) {
    commonPrefixLength += 1
  }

  const upwardSegments = new Array(currentDirSegments.length - commonPrefixLength).fill('..')
  const downwardSegments = targetSegments.slice(commonPrefixLength)
  return [...upwardSegments, ...downwardSegments].join('/') || getPathName(targetWorkspacePath)
}

function encodeLocalLinkHref(path: string): string {
  return encodeURI(path)
    .replace(/#/g, '%23')
    .replace(/\?/g, '%3F')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
}

function toFileUrl(path: string): string {
  const normalized = normalizeLocalFilePath(path)
  const encodedPath = encodeLocalLinkHref(normalized)

  if (normalized.startsWith('//')) {
    return `file:${encodedPath}`
  }

  if (normalized.startsWith('/') || WINDOWS_ABSOLUTE_PATH_RE.test(normalized)) {
    return `file://${normalized.startsWith('/') ? '' : '/'}${encodedPath}`
  }

  return encodedPath
}

function escapeMarkdownLinkText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\[/g, '\\[').replace(/\]/g, '\\]')
}

export function escapeMarkdownText(text: string): string {
  return text.replace(/\\/g, '\\\\')
}

function createMarkdownLink(href: string, label: string): string {
  return `[${escapeMarkdownLinkText(label)}](${href})`
}

function getDroppedFilePath(file: File): string | null {
  const droppedFile = file as DroppedFileWithPath
  return droppedFile.path || droppedFile.webkitRelativePath || null
}

export function normalizePathForCompare(path: string): string {
  const normalized = normalizeLocalFilePath(path).replace(/\/+$/, '')
  return WINDOWS_ABSOLUTE_PATH_RE.test(normalized) ? normalized.toLowerCase() : normalized
}

function getPathInsideRoot(path: string, root: string): string | null {
  const normalizedPath = normalizePathForCompare(path)
  const normalizedRoot = normalizePathForCompare(root)

  if (normalizedPath === normalizedRoot) {
    return ''
  }

  if (!normalizedPath.startsWith(`${normalizedRoot}/`)) {
    return null
  }

  return normalizeLocalFilePath(path).slice(normalizeLocalFilePath(root).replace(/\/+$/, '').length + 1)
}

async function getWorkspaceRelativePathForAbsolutePath(path: string): Promise<string | null> {
  const workspace = await getWorkspacePath()

  if (workspace.isCustom) {
    return getPathInsideRoot(path, workspace.path)
  }

  const appDir = await appDataDir()
  const defaultWorkspacePath = await join(appDir, 'article')
  return getPathInsideRoot(path, defaultWorkspacePath)
}

async function getMarkdownHrefForDroppedPath(path: string, currentFilePath: string): Promise<string> {
  const normalizedPath = normalizeLocalFilePath(path)
  const markdownPath = isRecordTabPath(currentFilePath) ? '' : currentFilePath

  if (isAbsoluteFsPath(normalizedPath)) {
    const workspaceRelativePath = await getWorkspaceRelativePathForAbsolutePath(normalizedPath)

    if (workspaceRelativePath !== null) {
      return encodeLocalLinkHref(toMarkdownRelativePath(markdownPath, workspaceRelativePath))
    }

    return toFileUrl(normalizedPath)
  }

  return encodeLocalLinkHref(toMarkdownRelativePath(markdownPath, normalizedPath))
}

async function createMarkdownLinksForDroppedPaths(files: DroppedFileLink[], currentFilePath: string): Promise<string[]> {
  return await Promise.all(
    files.map(async (file) => {
      const href = await getMarkdownHrefForDroppedPath(file.path, currentFilePath)
      return createMarkdownLink(href, file.label)
    })
  )
}

export function getFileUrlsFromDataTransfer(dataTransfer: DataTransfer): string[] {
  const uriList = dataTransfer.getData('text/uri-list')

  if (uriList) {
    return uriList
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(line => line && !line.startsWith('#') && line.startsWith('file://'))
  }

  const plainText = dataTransfer.getData('text/plain') || dataTransfer.getData('text')
  if (!plainText) {
    return []
  }

  return plainText
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.startsWith('file://'))
}

export async function getDroppedFileMarkdownLinks(dataTransfer: DataTransfer, currentFilePath: string): Promise<string[]> {
  const droppedFiles: DroppedFileLink[] = []

  if (hasFileManagerDragData(dataTransfer)) {
    const path = getFileManagerDragPath(dataTransfer).trim()
    if (path) {
      droppedFiles.push({ path, label: getPathName(path) })
    }
  } else {
    const fileUrls = getFileUrlsFromDataTransfer(dataTransfer)

    if (fileUrls.length > 0) {
      fileUrls.forEach((fileUrl) => {
        const path = normalizeLocalFilePath(getFilePathFromFileUrl(fileUrl))
        droppedFiles.push({ path, label: getPathName(path) })
      })
    } else {
      Array.from(dataTransfer.files || []).forEach((file) => {
        const path = getDroppedFilePath(file)
        if (path) {
          droppedFiles.push({ path, label: file.name || getPathName(path) })
        }
      })
    }
  }

  return await createMarkdownLinksForDroppedPaths(droppedFiles, currentFilePath)
}

export function resolveLocalLinkPath(href: string, currentFilePath: string): string {
  const decodedPath = safeDecodeURIComponent(stripLocalLinkFragment(href)).trim()

  if (!decodedPath) {
    return ''
  }

  if (isAbsoluteFsPath(decodedPath)) {
    return normalizeLocalFilePath(decodedPath)
  }

  const parentDir = currentFilePath.includes('/')
    ? currentFilePath.substring(0, currentFilePath.lastIndexOf('/'))
    : ''
  return normalizeLocalFilePath(parentDir ? `${parentDir}/${decodedPath}` : decodedPath)
}

export function isInternalFilePath(path: string): boolean {
  return INTERNAL_TEXT_FILE_PATH_RE.test(path) || INTERNAL_IMAGE_FILE_PATH_RE.test(path)
}

async function getOpenableLocalPath(path: string): Promise<string> {
  if (isAbsoluteFsPath(path)) {
    return path
  }

  const workspace = await getWorkspacePath()

  if (workspace.isCustom) {
    const pathOptions = await getFilePathOptions(path)
    return pathOptions.path
  }

  const appDir = await appDataDir()
  return await join(appDir, 'article', path)
}

export async function getLocalFileUrl(path: string) {
  return toFileUrl(await getOpenableLocalPath(path))
}

export async function openLocalPathWithDefaultApp(path: string) {
  await openPath(await getOpenableLocalPath(path))
}
