// ALMNC-96.4（P04 AC4）：研究 PoC 沒有啟動瀏覽器剪藏服務，設定開關停用並說明原因。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderV3, screen, waitFor } from '@/test/render-v3'
import { WebClipperSettings } from './web-clipper-settings'

const tauri = vi.hoisted(() => ({
  getIdentifier: vi.fn<() => Promise<string>>(),
  invoke: vi.fn<(command: string, args?: unknown) => Promise<unknown>>(),
}))

vi.mock('@tauri-apps/api/app', () => ({ getIdentifier: tauri.getIdentifier }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: tauri.invoke }))
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn() }))

const toggle = () => screen.getByRole('switch', { name: '啟用瀏覽器剪藏' })

beforeEach(() => {
  vi.clearAllMocks()
  tauri.invoke.mockImplementation(async command => command === 'get_web_clipper_status' ? { enabled: true, ready: true, port: 37421 } : undefined)
})

describe('瀏覽器剪藏設定', () => {
  it('研究 PoC：開關停用且顯示為關閉，附說明，不呼叫剪藏指令', async () => {
    tauri.getIdentifier.mockResolvedValue('tw.scottchen.NoteGen.research-poc')

    const { user } = renderV3(<WebClipperSettings />)

    expect(await screen.findByText('研究 PoC 版本不啟動瀏覽器剪藏服務，避免搶走正式版的擴充功能連線。')).toBeInTheDocument()
    expect(toggle()).toBeDisabled()
    expect(toggle()).not.toBeChecked()
    await user.click(toggle())
    expect(tauri.invoke).not.toHaveBeenCalled()
  })

  it('取得 identifier 之前維持停用', () => {
    tauri.getIdentifier.mockReturnValue(new Promise(() => {}))

    renderV3(<WebClipperSettings />)

    expect(toggle()).toBeDisabled()
    expect(tauri.invoke).not.toHaveBeenCalled()
  })

  it('正式版照原流程讀狀態並可切換', async () => {
    tauri.getIdentifier.mockResolvedValue('tw.scottchen.NoteGen')

    const { user } = renderV3(<WebClipperSettings />)

    await waitFor(() => expect(toggle()).toBeEnabled())
    expect(toggle()).toBeChecked()
    expect(screen.getByText('允許本機瀏覽器擴充功能自動連線、讀取標籤並儲存記錄。')).toBeInTheDocument()
    await user.click(toggle())
    await waitFor(() => expect(tauri.invoke).toHaveBeenCalledWith('set_web_clipper_enabled', { enabled: false }))
    expect(toggle()).not.toBeChecked()
  })
})
