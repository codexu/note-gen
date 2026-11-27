// ALMNC-96.9：「重試」還在跑時提示就被拿掉（換畫面、測試環境關閉），回來後不能再更新已卸載的元件。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderV3, screen } from '@/test/render-v3'
import useCollectStore from '@/stores/collect'
import { CollectLoadNotice } from './collect-load-notice'

const rejections: unknown[] = []
const record = (reason: unknown) => { rejections.push(reason) }
const originalHydrate = useCollectStore.getState().hydrate

afterEach(() => {
  vi.unstubAllGlobals()
  process.off('unhandledRejection', record)
  useCollectStore.setState({ hydrate: originalHydrate, loadError: null })
  rejections.length = 0
})

describe('CollectLoadNotice 的重試', () => {
  it('retry_finishing_after_unmount_and_teardown_leaves_no_unhandled_rejection', async () => {
    let finish!: () => void
    const hydrate = vi.fn(() => new Promise<void>(resolve => { finish = resolve }))
    useCollectStore.setState({ hydrate, loadError: 'quarantine' })
    const { user, unmount } = renderV3(<CollectLoadNotice />)
    await user.click(screen.getByRole('button', { name: '重試' }))
    expect(hydrate).toHaveBeenCalledOnce()
    unmount()

    // React 19 不再對卸載後的 setState 發警告；拿掉 window 模擬測試環境已拆除，這時還 setState 就會丟例外。
    process.on('unhandledRejection', record)
    vi.stubGlobal('window', undefined)
    finish()
    await new Promise(resolve => setTimeout(resolve, 20))

    expect(rejections).toEqual([])
  })
})
