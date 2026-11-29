// @vitest-environment jsdom
// Fork（almanac ALMNC-56.3 P01）：AI 回覆串流時 chat store 每段都會更新；編輯區只取用到的欄位，
// 不因串流重繪（用 React Profiler 數 commit，並數編輯器本身的 render 次數）。
import { act, createElement as h, Profiler } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { NextIntlClientProvider } from 'next-intl'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, renderV3, screen, waitFor } from '@/test/render-v3'
import '@/test/setup-ui'
import type { Mark } from '@/db/marks'
import zhTW from '../../../../../messages/zh-TW.json'

await vi.hoisted(async () => {
  vi.stubGlobal('React', (await import('react')).default)
  // Node 的 localStorage 全域會蓋掉 jsdom 的 Storage。
  const values = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
    clear: () => values.clear(),
  })
})

const editorRenders = vi.hoisted(() => ({ count: 0 }))

vi.mock('@tauri-apps/plugin-store', () => ({
  Store: { load: async () => ({ get: async () => undefined, set: async () => {}, save: async () => {} }) },
}))
vi.mock('@tauri-apps/plugin-os', () => ({ platform: () => { throw new Error('not tauri') } }))
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: 'main', hide: async () => {} }) }))
vi.mock('@/lib/tauri-event-listener', () => ({ listenTauriEvent: async () => () => {} }))
vi.mock('@/lib/workspace', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/workspace')>()),
  getWorkspacePath: async () => ({ path: '/vault', isCustom: true }),
}))
vi.mock('./markdown/md-editor-wrapper', () => ({
  MdEditor: ({ filePath }: { filePath: string }) => {
    editorRenders.count++
    return h('div', { 'data-testid': 'md-editor' }, filePath)
  },
}))
vi.mock('./markdown/lazy-tiptap-editor', () => ({
  LazyTipTapEditor: ({ contentHeader }: { contentHeader?: React.ReactNode }) => contentHeader ?? null,
}))
vi.mock('./editor-note-toolbar', () => ({ EditorNoteToolbar: () => null }))
vi.mock('@/components/plugins/plugin-embedded-views', () => ({ PluginEmbeddedViews: () => null }))
vi.mock('@/components/plugins/plugin-document-preview', () => ({ PluginDocumentPreview: () => null }))
vi.mock('@/components/plugins/plugin-view-surface', () => ({ PluginViewSurface: () => null }))
vi.mock('./browser-panel', () => ({ BrowserPanel: () => null }))
vi.mock('./image/image-editor', () => ({ ImageEditor: () => null }))
vi.mock('./folder', () => ({ FolderView: () => null }))
vi.mock('@/app/core/main/bases/bases-page', () => ({ default: () => null }))
vi.mock('@/app/core/main/obsidian-canvas/obsidian-canvas-page', () => ({ default: () => null }))
const record: Mark = {
  id: 9, type: 'link', url: 'https://example.com', content: '', deleted: 0, tagId: 0, createdAt: 1,
}

vi.mock('@/db/tags', async importOriginal => ({
  ...await importOriginal<typeof import('@/db/tags')>(),
  getTags: async () => [],
}))
vi.mock('@/db/marks', async importOriginal => ({
  ...await importOriginal<typeof import('@/db/marks')>(),
  getMarkById: async () => record,
}))
vi.mock('../canvas/canvas-editor', () => ({ CanvasEditor: () => null }))

const { useUiModeStore } = await import('@/lib/fork-ui')
const { default: useArticleStore } = await import('@/stores/article')
const { default: useMarkStore } = await import('@/stores/mark')
const { useDocSwitcherStore } = await import('@/stores/doc-switcher')
const { default: useChatStore } = await import('@/stores/chat')
const { useSidebarStore } = await import('@/stores/sidebar')
const { EditorLayout } = await import('./editor-layout')

let container: HTMLDivElement
let root: Root
let commits = 0

function renderTree() {
  root.render(h(NextIntlClientProvider, { locale: 'zh-TW', messages: zhTW, timeZone: 'Asia/Taipei', children:
    h(Profiler, { id: 'editor', onRender: () => { commits++ }, children: h(EditorLayout) }),
  }))
}

async function flush() {
  for (let index = 0; index < 5; index++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  }
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  useUiModeStore.setState({ mode: 'v3' })
  const tab = { id: 't1', path: 'note.md', name: 'note.md', isFolder: false, kind: 'file' as const }
  useArticleStore.setState({
    initOpenTabs: async () => {},
    initShowCloudFiles: async () => {},
    openTabs: [tab],
    activeTabId: 't1',
    activeFilePath: 'note.md',
  })
  editorRenders.count = 0
  commits = 0
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() => renderTree())
  await flush()
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('P01: the editor ignores AI streaming updates', () => {
  it('mounts the markdown editor for the open note', () => {
    expect(container.querySelector('[data-testid="md-editor"]')?.textContent).toBe('note.md')
    expect(editorRenders.count).toBeGreaterThan(0)
  })

  it('does not re-render while the chat store streams a reply chunk by chunk', () => {
    const commitsBefore = commits
    const editorBefore = editorRenders.count
    for (let chunk = 1; chunk <= 20; chunk++) {
      act(() => {
        useChatStore.setState({
          chats: [{ id: 1, role: 'system', content: 'x'.repeat(chunk), createdAt: Date.now() } as never],
          loading: true,
        })
      })
    }
    act(() => useChatStore.setState({ loading: false }))
    expect(commits).toBe(commitsBefore)
    expect(editorRenders.count).toBe(editorBefore)
  })

  it('does not re-render when an unrelated sidebar field changes', () => {
    const commitsBefore = commits
    act(() => useSidebarStore.setState({ sidebarSearchFocusRequest: useSidebarStore.getState().sidebarSearchFocusRequest + 1 }))
    act(() => useSidebarStore.setState({ fileSidebarVisible: !useSidebarStore.getState().fileSidebarVisible }))
    expect(commits).toBe(commitsBefore)
  })
})

describe('P02: the editor is memoised', () => {
  it('does not re-render when the parent (the resizable page) re-renders', () => {
    const editorBefore = editorRenders.count
    for (let frame = 0; frame < 5; frame++) act(() => renderTree())
    expect(editorRenders.count).toBe(editorBefore)
  })
})


it('preserves a failed record draft through the recent-tab limit and releases it after retry', async () => {
  act(() => root.unmount())
  root = createRoot(container)
  window.localStorage.clear()
  const updateMark = vi.fn<ReturnType<typeof useMarkStore.getState>['updateMark']>()
    .mockRejectedValueOnce(new Error('record write failed'))
    .mockImplementation(async mark => {
      useMarkStore.setState({ marks: [mark] })
    })
  const previous = useMarkStore.getState()
  useMarkStore.setState({ marks: [record], updateMark })
  const noteTabs = Array.from({ length: 9 }, (_, index) => ({
    id: `note-${index}`, path: `note-${index}.md`, name: `note-${index}`, isFolder: false, kind: 'file' as const,
  }))
  const recordTab = {
    id: 'record://mark/9', path: 'record://mark/9', name: '測試記錄', kind: 'record' as const, markId: 9, isFolder: false,
  }
  useArticleStore.setState({ openTabs: [recordTab, ...noteTabs], activeTabId: recordTab.id, activeFilePath: '' })
  const view = renderV3(h(EditorLayout))
  const url = zhTW.record.mark.detail.linkUrl
  const retryName = `${zhTW.record.mark.detail.saveFailed} · ${zhTW.record.mark.detail.retrySave}`
  try {
    await view.user.click(await screen.findByRole('tab', { name: /測試記錄/ }))
    const input = await screen.findByRole('textbox', { name: url })
    fireEvent.change(input, { target: { value: 'https://example.com/draft' } })
    await screen.findByRole('button', { name: retryName })

    act(() => useDocSwitcherStore.setState({ recency: [...noteTabs.map(tab => tab.id), recordTab.id] }))
    expect(screen.getByRole('textbox', { name: url })).toBe(input)

    // The original input and the retry action remain mounted after a background
    // visit pushes the record outside the eight most recent documents.
    await view.user.click(screen.getByRole('tab', { name: /note-0，/ }))
    await waitFor(() => expect(input).toBeInTheDocument())

    await view.user.click(screen.getByRole('tab', { name: /測試記錄/ }))
    expect(await screen.findByRole('textbox', { name: url })).toHaveValue('https://example.com/draft')
    await view.user.click(screen.getByRole('button', { name: retryName }))
    await waitFor(() => expect(screen.queryByRole('button', { name: retryName })).toBeNull())
    expect(updateMark).toHaveBeenCalledTimes(2)
    act(() => useDocSwitcherStore.setState({ recency: [...noteTabs.map(tab => tab.id), recordTab.id] }))
    await view.user.click(screen.getByRole('tab', { name: /note-0，/ }))
    await waitFor(() => expect(input).not.toBeInTheDocument())
  } finally {
    view.unmount()
    useMarkStore.setState({ marks: previous.marks, updateMark: previous.updateMark })
  }
})
