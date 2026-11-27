// ALMNC-96.4（P04 AC8＋R6）：研究 PoC 的設定頁不能啟用開機自動啟動。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderV3, screen, waitFor } from '@/test/render-v3'
import { SystemBehaviorSettings } from './system-behavior-settings'

const tauri = vi.hoisted(() => ({
  getIdentifier: vi.fn<() => Promise<string>>(),
  enable: vi.fn(async () => {}),
  disable: vi.fn(async () => {}),
  isEnabled: vi.fn(async () => false),
}))
const settings = vi.hoisted(() => ({
  autostartMinimized: false,
  closeBehavior: 'minimize',
  setAutostartMinimized: vi.fn(async () => {}),
  setCloseBehavior: vi.fn(async () => {}),
}))

vi.mock('@tauri-apps/api/app', () => ({ getIdentifier: tauri.getIdentifier }))
vi.mock('@tauri-apps/plugin-autostart', () => ({
  enable: tauri.enable,
  disable: tauri.disable,
  isEnabled: tauri.isEnabled,
}))
vi.mock('@/stores/setting', () => ({ default: () => settings }))

const autostartSwitch = () => screen.getByRole('switch', { name: '開機啟動' })
const minimizedSwitch = () => screen.getByRole('switch', { name: '自動啟動後隱藏主視窗' })

beforeEach(() => vi.clearAllMocks())

describe('poc_bootstrap_skips_shortcuts_and_autostart_registration：設定頁', () => {
  it('PoC 的開機啟動開關停用，點了也不呼叫 autostart 外掛', async () => {
    tauri.getIdentifier.mockResolvedValue('tw.scottchen.NoteGen.research-poc')

    const { user } = renderV3(<SystemBehaviorSettings />)

    expect(await screen.findByText('研究 PoC 版本不提供開機自動啟動')).toBeInTheDocument()
    expect(autostartSwitch()).toBeDisabled()
    expect(minimizedSwitch()).toBeDisabled()
    await user.click(autostartSwitch())
    await user.click(minimizedSwitch())
    expect(tauri.isEnabled).not.toHaveBeenCalled()
    expect(tauri.enable).not.toHaveBeenCalled()
    expect(tauri.disable).not.toHaveBeenCalled()
    expect(settings.setAutostartMinimized).not.toHaveBeenCalled()
  })

  it('取得 identifier 之前開關維持停用且不讀 autostart 狀態；正式版取得後可啟用', async () => {
    let resolveIdentifier!: (identifier: string) => void
    tauri.getIdentifier.mockReturnValue(new Promise(resolve => { resolveIdentifier = resolve }))

    const { user } = renderV3(<SystemBehaviorSettings />)

    expect(autostartSwitch()).toBeDisabled()
    await user.click(autostartSwitch())
    expect(tauri.isEnabled).not.toHaveBeenCalled()
    expect(tauri.enable).not.toHaveBeenCalled()

    resolveIdentifier('tw.scottchen.NoteGen')
    await waitFor(() => expect(autostartSwitch()).toBeEnabled())
    expect(screen.getByText('登入系統後自動啟動 Almanac Notes')).toBeInTheDocument()
    await user.click(autostartSwitch())
    await waitFor(() => expect(tauri.enable).toHaveBeenCalledOnce())
  })

  it('讀不到 identifier 時開關維持停用', async () => {
    tauri.getIdentifier.mockRejectedValue(new Error('ipc unavailable'))
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})

    renderV3(<SystemBehaviorSettings />)
    await waitFor(() => expect(error).toHaveBeenCalled())

    expect(autostartSwitch()).toBeDisabled()
    expect(tauri.isEnabled).not.toHaveBeenCalled()
    error.mockRestore()
  })
})
