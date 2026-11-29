// Fork（almanac ALMNC-96.5）：公開網頁擷取的轉向與私有位址檢查。
// plugin-http 是假的：這裡只能證明送出的參數與自己的逐跳邏輯；原生端是否照 maxRedirections:0 不跟隨，要在 App 裡實測。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { assertPublicWebUrl, capturePublicWebPage } from './service'

const boundary = vi.hoisted(() => ({ httpFetch: vi.fn() }))
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: boundary.httpFetch }))

const PAGE = '這是公開頁面的正文。'.repeat(20)
const ok = () => new Response(PAGE, { headers: { 'content-type': 'text/plain; charset=utf-8' } })
const redirect = (location: string, status = 302) => new Response(null, { status, headers: { location } })
const urls = () => boundary.httpFetch.mock.calls.map(call => call[0])

beforeEach(() => {
  boundary.httpFetch.mockReset().mockImplementation(async () => ok())
  vi.stubGlobal('window', globalThis)
})
afterEach(() => vi.unstubAllGlobals())

describe('assertPublicWebUrl', () => {
  it.each([
    'http://0.0.0.0/', 'http://0/', 'http://localhost./', 'http://LocalHost../', 'http://printer.local./',
    'http://100.64.0.1/', 'http://100.100.100.100/', 'http://100.127.255.255/',
    'http://localhost/', 'http://127.0.0.1/', 'http://127.0.0.1./', 'http://10.0.0.1/', 'http://192.168.1.1/',
    'http://172.16.0.1/', 'http://169.254.169.254/', 'http://[::1]/', 'http://[::ffff:100.64.0.1]/',
  ])('拒絕 %s', value => {
    expect(() => assertPublicWebUrl(value)).toThrow('Only public HTTP(S) URLs can be read')
  })

  it.each([
    'http://100.63.255.255/', 'http://100.128.0.1/', 'http://100.example.com/', 'https://example.com./', 'https://localhost.example.com/',
  ])('放行 %s', value => {
    expect(() => assertPublicWebUrl(value)).not.toThrow()
  })
})

describe('capturePublicWebPage：轉向', () => {
  it('每一跳都要求原生端不要自己跟隨轉向', async () => {
    boundary.httpFetch.mockImplementationOnce(async () => redirect('https://example.test/b'))
    await capturePublicWebPage('https://example.test/a')
    expect(boundary.httpFetch).toHaveBeenCalledTimes(2)
    for (const [, init] of boundary.httpFetch.mock.calls) expect(init).toMatchObject({ maxRedirections: 0, redirect: 'manual' })
  })

  it.each([
    'http://127.0.0.1/admin', 'http://localhost./admin', 'http://0.0.0.0:8080/', 'http://100.64.0.1/', 'http://[::1]/',
    'http://192.168.1.1/', 'file:///etc/passwd', 'https://user:secret@example.test/', 'http://[broken',
  ])('轉向 %s：不發第二個請求', async location => {
    boundary.httpFetch.mockImplementationOnce(async () => redirect(location))
    const result = await capturePublicWebPage('https://example.test/a')
    expect(urls()).toEqual(['https://example.test/a'])
    expect(result).toMatchObject({ status: 'failed', errorCode: 'invalid-url', finalUrl: 'https://example.test/a', plainText: '' })
  })

  it('公開的轉向鏈逐跳檢查，finalUrl 是最後真正請求的網址', async () => {
    boundary.httpFetch
      .mockImplementationOnce(async () => redirect('/b', 301))
      .mockImplementationOnce(async () => redirect('https://other.test/c', 307))
    const result = await capturePublicWebPage('https://example.test/a')
    expect(urls()).toEqual(['https://example.test/a', 'https://example.test/b', 'https://other.test/c'])
    expect(result).toMatchObject({ status: 'success', requestedUrl: 'https://example.test/a', finalUrl: 'https://other.test/c' })
  })

  it('最多跟 5 次轉向', async () => {
    let hop = 0
    boundary.httpFetch.mockImplementation(async () => redirect(`https://example.test/${++hop}`))
    await expect(capturePublicWebPage('https://example.test/0')).resolves.toMatchObject({ status: 'failed', errorCode: 'redirect-limit' })
    expect(boundary.httpFetch).toHaveBeenCalledTimes(6)
  })
})

describe('capturePublicWebPage：呼叫端取消', () => {
  it('呼叫前就取消：一個請求都不發', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(capturePublicWebPage('https://example.test/a', { signal: controller.signal }))
      .resolves.toMatchObject({ status: 'failed', errorCode: 'timeout' })
    expect(boundary.httpFetch).not.toHaveBeenCalled()
  })

  it('兩跳之間取消：不發下一跳', async () => {
    const controller = new AbortController()
    boundary.httpFetch.mockImplementationOnce(async () => {
      controller.abort()
      return redirect('https://example.test/b')
    })
    await expect(capturePublicWebPage('https://example.test/a', { signal: controller.signal }))
      .resolves.toMatchObject({ status: 'failed', errorCode: 'timeout' })
    expect(urls()).toEqual(['https://example.test/a'])
  })
})
