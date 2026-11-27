// Fork（almanac ALMNC-96.5）：圖片下載的轉向檢查（和網頁擷取同一個缺口）。plugin-http 與檔案系統是假的。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cacheCapturedRecordImage, localizeCapturedImages } from './images'
import type { WebCaptureResult } from './types'

const boundary = vi.hoisted(() => ({ httpFetch: vi.fn(), writeFile: vi.fn() }))
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: boundary.httpFetch }))
vi.mock('@tauri-apps/plugin-fs', () => ({ BaseDirectory: { AppData: 1 }, mkdir: vi.fn(), remove: vi.fn(), writeFile: boundary.writeFile }))

const PNG = new Uint8Array(512).fill(0)
PNG.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const ok = () => new Response(PNG, { headers: { 'content-type': 'image/png' } })
const redirect = (location: string) => new Response(null, { status: 302, headers: { location } })

beforeEach(() => {
  boundary.httpFetch.mockReset().mockImplementation(async () => ok())
  boundary.writeFile.mockReset()
  vi.stubGlobal('window', globalThis)
})
afterEach(() => vi.unstubAllGlobals())

describe('圖片下載的轉向', () => {
  it('每一跳都要求原生端不要自己跟隨轉向，公開轉向照常下載', async () => {
    boundary.httpFetch.mockImplementationOnce(async () => redirect('https://cdn.test/b.png'))
    await expect(cacheCapturedRecordImage('https://img.test/a.png', 'https://page.test/', 'rec1'))
      .resolves.toMatchObject({ imagePath: 'image/rec1.png' })
    expect(boundary.httpFetch.mock.calls.map(call => call[0])).toEqual(['https://img.test/a.png', 'https://cdn.test/b.png'])
    for (const [, init] of boundary.httpFetch.mock.calls) expect(init).toMatchObject({ maxRedirections: 0, redirect: 'manual' })
  })

  it.each(['http://127.0.0.1/a.png', 'http://localhost./a.png', 'http://0.0.0.0/a.png', 'http://100.64.0.1/a.png'])(
    '轉向 %s：不發第二個請求、不寫檔', async location => {
      boundary.httpFetch.mockImplementationOnce(async () => redirect(location))
      await expect(cacheCapturedRecordImage('https://img.test/a.png', 'https://page.test/', 'rec1')).rejects.toThrow('Only public')
      expect(boundary.httpFetch).toHaveBeenCalledTimes(1)
      expect(boundary.writeFile).not.toHaveBeenCalled()
    })

  it('整批在地化走同一條下載路徑', async () => {
    boundary.httpFetch.mockImplementationOnce(async () => redirect('http://127.0.0.1/a.png'))
    const result = { contentMarkdown: '![a](https://img.test/a.png)', imageUrls: ['https://img.test/a.png'], finalUrl: 'https://page.test/' }
    await expect(localizeCapturedImages(result as WebCaptureResult, 'group1'))
      .resolves.toMatchObject({ downloadedCount: 0, failedCount: 1 })
    expect(boundary.httpFetch).toHaveBeenCalledTimes(1)
    expect(boundary.httpFetch.mock.calls[0][1]).toMatchObject({ maxRedirections: 0 })
  })
})
