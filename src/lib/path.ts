import { sep } from '@tauri-apps/api/path'
import type { DirTree } from "@/stores/article"

// POSIX 文件名可以包含反斜杠。预渲染和非 Tauri 环境也保留原名。
export function normalizePathSeparators(path: string) {
  if (!path.includes('\\') || typeof window === 'undefined') return path
  try {
    return sep() === '\\' ? path.replace(/\\/g, '/') : path
  } catch {
    return path
  }
}

export function getPathName(path: string) {
  return normalizePathSeparators(path).split('/').pop() || ''
}

function isAbsoluteOrVirtualPath(path: string) {
  return (
    path.startsWith('/')
    || /^[a-zA-Z]:[\\/]/.test(path)
    || path.startsWith('\\\\')
    || /^[a-zA-Z][a-zA-Z\d+.-]*:\/\//.test(path)
  )
}

/**
 * 规范化工作区相对路径，统一使用 `/` 分隔符。
 * 保留绝对路径（含 Windows 盘符与 UNC 路径）及虚拟标签路径（如 `record://`、`canvas://`）。
 */
export function normalizeRelativePath(path: string) {
  if (!path || isAbsoluteOrVirtualPath(path)) {
    return path
  }
  return normalizePathSeparators(path)
    .replace(/^(?:\.\/)+/, '')
    .replace(/\/+/g, '/')
    .replace(/^\/+|\/+$/g, '')
}

export function joinRelativePath(...parts: string[]) {
  return parts
    .map(part => normalizePathSeparators(part.trim()).replace(/^\/+|\/+$/g, ''))
    .filter(Boolean)
    .join('/')
}

// 计算父目录路径
export function computedParentPath(item: DirTree) {
  let path = item.name
  function readParentPath(item: DirTree) {
    if (item.parent) {
      path = item.parent.name + '/' + path
      if (item.parent.parent) {
        readParentPath(item.parent)
      }
    }
  }
  readParentPath(item)
  return path
}

export function getCurrentFolder(path: string, fileTree: DirTree[]) {
  const normalizedPath = normalizeRelativePath(path)
  if (normalizedPath === '') {
    return undefined
  }
  let currentFolder: DirTree | undefined
  const levels = normalizedPath.split('/')

  for (let index = 0; index < levels.length; index++) {
    const level = levels[index]
    let currentIndex = -1
    if (index === 0) {
      currentIndex = fileTree.findIndex(item => item.name === level)
    } else {
      const _index = currentFolder?.children?.findIndex(item => item.name === level)
      currentIndex = _index === undefined ? -1 : _index
    }
    if (index === 0) {
      currentFolder = fileTree[currentIndex]
    } else {
      currentFolder = currentFolder?.children?.[currentIndex]
    }
  }

  return currentFolder
}
