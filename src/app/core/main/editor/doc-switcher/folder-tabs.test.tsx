// @vitest-environment jsdom
// almanac ALMNC-97.3／97.9：樣式 B 資料夾標籤——位置固定、放不下時橫向捲動與「全部 N」選單、切換動畫方向、點標籤切換。
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { NextIntlClientProvider } from 'next-intl'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import zhTW from '../../../../../../messages/zh-TW.json'
import type { TabInfo } from '../tab-bar'
import { useDocSwitcherStore } from '@/stores/doc-switcher'
import { DocSwitcher } from './doc-switcher'
import { FolderTabsSwitcher } from './folder-tabs'

const tab = (id: string, extra: Partial<TabInfo> = {}): TabInfo => ({ id, path: `${id}.md`, name: `${id}.md`, isFolder: false, kind: 'file', ...extra })

let host: HTMLDivElement
let root: Root
let rowWidth = 0

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return this.hasAttribute('data-doc-switcher-row') ? rowWidth : 0 } })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

async function render(tabs: TabInfo[], activeTabId: string, onSwitch = vi.fn()) {
  await act(async () => root.render(
    <NextIntlClientProvider locale="zh-TW" messages={zhTW} timeZone="Asia/Taipei">
      <FolderTabsSwitcher tabs={tabs} activeTabId={activeTabId} onSwitch={onSwitch} onClose={vi.fn()} onPin={vi.fn()} onUnpin={vi.fn()} onCloseOthers={vi.fn()} onCloseAll={vi.fn()} onMoveToNewWindow={vi.fn()} cycleTargetId={null} onWheel={vi.fn()}>
        <div>content</div>
      </FolderTabsSwitcher>
    </NextIntlClientProvider>,
  ))
  return onSwitch
}

const tabNames = () => [...host.querySelectorAll('[role="tab"]')].map(el => el.textContent)

it('寬度夠時依傳入順序全部顯示，沒有「全部分頁」按鈕', async () => {
  rowWidth = 2000
  await render([tab('p', { pinned: true }), tab('a'), tab('b')], 'a')
  expect(tabNames()).toEqual(['p', 'a', 'b'])
  expect(host.textContent).not.toContain('全部')
  expect(host.querySelector('[aria-selected="true"]')?.textContent).toBe('a')
})

it('放不下時所有標籤仍照原順序留在列上（橫向捲動），並出現「全部 N」', async () => {
  rowWidth = 300
  await render([tab('a'), tab('b'), tab('c'), tab('d')], 'd')
  expect(tabNames()).toEqual(['a', 'b', 'c', 'd'])
  expect(host.textContent).toContain('全部 4')
})

it('切換和最近使用順序改變都不會移動標籤', async () => {
  rowWidth = 2000
  useDocSwitcherStore.setState({ style: 'folder', recency: ['a', 'b', 'c'] })
  const tabs = [tab('a'), tab('b'), tab('c')]
  const show = (activeTabId: string) => act(async () => root.render(
    <NextIntlClientProvider locale="zh-TW" messages={zhTW} timeZone="Asia/Taipei">
      <DocSwitcher tabs={tabs} activeTabId={activeTabId} onSwitch={vi.fn()} onClose={vi.fn()} onPin={vi.fn()} onUnpin={vi.fn()} onCloseOthers={vi.fn()} onCloseAll={vi.fn()} onMoveToNewWindow={vi.fn()}>
        <div>content</div>
      </DocSwitcher>
    </NextIntlClientProvider>,
  ))
  await show('a')
  await act(async () => useDocSwitcherStore.setState({ recency: ['c', 'a', 'b'] }))
  await show('c')
  expect(tabNames()).toEqual(['a', 'b', 'c'])
  expect(host.querySelector('[aria-selected="true"]')?.textContent).toBe('c')
})

it('內容往切換方向淡入：往右切從右邊進、往左切從左邊進', async () => {
  rowWidth = 2000
  const animate = vi.fn()
  Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate })
  const tabs = [tab('a'), tab('b'), tab('c')]
  await render(tabs, 'a')
  expect(animate).not.toHaveBeenCalled()
  await render(tabs, 'c')
  expect(animate.mock.lastCall?.[0][0].transform).toBe('translateX(16px)')
  await render(tabs, 'b')
  expect(animate.mock.lastCall?.[0][0].transform).toBe('translateX(-16px)')
  delete (HTMLElement.prototype as { animate?: unknown }).animate
})

it('點標籤切換到那一篇；點目前這張不會重複切換', async () => {
  rowWidth = 2000
  const onSwitch = await render([tab('a'), tab('b')], 'a')
  const [first, second] = host.querySelectorAll<HTMLElement>('[role="tab"]')
  await act(async () => first.click())
  expect(onSwitch).not.toHaveBeenCalled()
  await act(async () => second.click())
  expect(onSwitch).toHaveBeenCalledWith('b')
})

it('標籤的無障礙名稱含位置；固定的分頁沒有關閉鈕', async () => {
  rowWidth = 2000
  await render([tab('p', { pinned: true }), tab('a')], 'p')
  const first = host.querySelector('[role="tab"]')!
  expect(first.getAttribute('aria-label')).toBe('p，第 1 張，共 2 張')
  expect(first.querySelector('button')).toBeNull()
})

it('標籤之間用方向鍵移動焦點，Enter 切換', async () => {
  rowWidth = 2000
  const onSwitch = await render([tab('a'), tab('b'), tab('c')], 'a')
  const tabs = [...host.querySelectorAll<HTMLElement>('[role="tab"]')]
  tabs[0].focus()
  await act(async () => { tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })) })
  expect(document.activeElement).toBe(tabs[1])
  await act(async () => { tabs[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })) })
  await act(async () => { tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })) })
  expect(document.activeElement).toBe(tabs[2])
  await act(async () => { tabs[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
  expect(onSwitch).toHaveBeenCalledWith('c')
})
