import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { TooltipButton } from "@/components/tooltip-button"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Label } from "@/components/ui/label"
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslations } from 'next-intl'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
} from "@/components/ui/drawer"
import { Input } from "@/components/ui/input"
import { insertMark } from "@/db/marks"
import useMarkStore from "@/stores/mark"
import useTagStore from "@/stores/tag"
import { Link, CircleX } from "lucide-react"
import { useState, useEffect, useCallback, useRef } from "react"
import { v4 as uuidv4 } from 'uuid'
import emitter from '@/lib/emitter'
import { useIsMobileApp } from '@/hooks/use-mobile'
import { isMobileDevice as checkIsMobileDevice } from '@/lib/check'
import { hasText, readText } from 'tauri-plugin-clipboard-api'
import { Store } from '@tauri-apps/plugin-store'
import { invoke } from '@tauri-apps/api/core'
import { toast } from '@/hooks/use-toast'
import { RecordSaveTarget } from './record-save-target'
import useSettingStore from '@/stores/setting'
import { getRecordSaveTagIdFromTags } from '@/lib/record-save-target'
import { useRecordCompletion } from './use-record-completion'
import { captureLink } from '@/lib/link-capture'
import {
  localizeCapturedImages,
  removeLinkAssetGroup,
} from '@/lib/web-capture/images'

type BrowserPageContent = { title: string; url: string; text: string; truncated: boolean }

// 检查是否是有效的 URL
function isValidUrl(text: string): boolean {
  if (!text || text.trim().length === 0) return false
  const trimmed = text.trim()
  // 支持带或不带协议的 URL
  const urlPattern = /^https?:\/\/.+/i
  const domainPattern = /^([a-z0-9]+(-[a-z0-9]+)*\.)+[a-z]{2,}/i
  return urlPattern.test(trimmed) || domainPattern.test(trimmed)
}

export function ControlLink({ shortcut, pageUrl, browserTabId, browserToolbar = false }: { shortcut?: string; pageUrl?: string; browserTabId?: string; browserToolbar?: boolean } = {}) {
  const t = useTranslations();
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState('')
  const urlInput = useRef<HTMLInputElement>(null)
  const clipboardRequest = useRef(0)
  const [loading, setLoading] = useState(false)
  const [autoReadClipboard, setAutoReadClipboard] = useState(true)
  const mobileApp = useIsMobileApp()
  const isMobile = !browserToolbar && (mobileApp || checkIsMobileDevice())
  const completeRecord = useRecordCompletion()

  const { currentTagId, tags, fetchTags, initTags } = useTagStore()
  const { addQueue, setQueue, removeQueue } = useMarkStore()
  const [creatingTag, setCreatingTag] = useState(false)
  const [selectedTagId, setSelectedTagId] = useState<number>(currentTagId)

  // 初始化时从 store 读取设置
  useEffect(() => {
    if (browserToolbar) return
    async function loadSetting() {
      try {
        const store = await Store.load('store.json')
        const savedValue = await store.get<boolean>('autoReadClipboard')
        if (savedValue !== null && savedValue !== undefined) {
          setAutoReadClipboard(savedValue)
        }
      } catch {
        // 忽略加载错误
      }
    }
    loadSetting()
  }, [browserToolbar])

  const checkClipboard = useCallback(async (enabled = autoReadClipboard) => {
    const request = ++clipboardRequest.current
    if (!enabled || url) return
    try {
      if (!await hasText()) return
      const value = await readText()
      if (value && isValidUrl(value) && request === clipboardRequest.current) {
        setUrl(current => current || value.trim())
      }
    } catch {
      // Clipboard access is optional.
    }
  }, [autoReadClipboard, url])

  const handleAutoReadChange = useCallback(async (checked: boolean) => {
    setAutoReadClipboard(checked)
    void checkClipboard(checked)
    try {
      const store = await Store.load('store.json')
      await store.set('autoReadClipboard', checked)
    } catch {
      // Keep the in-memory preference.
    }
  }, [checkClipboard])

  const prepareUrl = useCallback(async () => {
    if (browserToolbar) {
      setUrl(pageUrl || '')
      return
    }
    await checkClipboard()
  }, [browserToolbar, checkClipboard, pageUrl])

  const handleOpen = useCallback(async () => {
    setOpen(true)
    await prepareUrl()
  }, [prepareUrl])

  const handleOpenChange = useCallback(async (open: boolean) => {
    if (!open) ++clipboardRequest.current
    setOpen(open)
    if (open) {
      await prepareUrl()
    }
  }, [prepareUrl])

  useEffect(() => {
    if (browserToolbar) return
    emitter.on('toolbar-shortcut-link', handleOpen)
    return () => {
      emitter.off('toolbar-shortcut-link', handleOpen)
    }
  }, [browserToolbar, handleOpen])

  if (useInputsChanged([open]) && !open) setCreatingTag(false)

  useEffect(() => {
    if (!open) return

    let cancelled = false
    const prepareTags = async () => {
      await initTags()
      await fetchTags()
      if (!cancelled) {
        const tagState = useTagStore.getState()
        const settingState = useSettingStore.getState()
        setSelectedTagId(getRecordSaveTagIdFromTags({
          mode: settingState.recordSaveTargetMode,
          currentTagId: tagState.currentTagId,
          lastTagId: settingState.lastRecordTagId,
          fixedTagId: settingState.fixedRecordTagId,
          tagIds: tagState.tags.map((tag) => tag.id),
        }))
      }
    }

    void prepareTags()
    return () => {
      cancelled = true
    }
  }, [fetchTags, initTags, open])

  // 清空输入框
  function handleClear() {
    ++clipboardRequest.current
    setUrl('')
    urlInput.current?.focus({ preventScroll: true })
  }

  async function handleSuccess() {
    if (!url.trim() || creatingTag || loading) return
    ++clipboardRequest.current
    let targetUrl = url.trim()
    if (!/^https?:\/\//i.test(targetUrl)) {
      targetUrl = `https://${targetUrl}`
      setUrl(targetUrl)
    }
    
    setLoading(true)
    const queueId = uuidv4()
    
    // 添加到队列中显示加载状态
    addQueue({
      queueId,
      tagId: selectedTagId,
      type: 'link',
      progress: '0%',
      startTime: Date.now()
    })
    let shouldCleanupAssets = false

    try {
      const browserPagePromise = browserTabId
        ? invoke<BrowserPageContent>('browser_get_content', { tabId: browserTabId }).catch(() => null)
        : Promise.resolve(null)
      setQueue(queueId, { progress: '30%' });
      const page = await captureLink(targetUrl)
      const currentPage = await browserPagePromise
      let browserPage: BrowserPageContent | null = null
      if (currentPage?.text) {
        try {
          if (new URL(currentPage.url).href === new URL(targetUrl).href) browserPage = currentPage
        } catch {
          // Keep the original link capture result for an invalid edited URL.
        }
      }
      setQueue(queueId, { progress: '65%' })
      const localizedImages = await localizeCapturedImages(page, queueId)
      shouldCleanupAssets = localizedImages.savedPaths.length > 0
      setQueue(queueId, { progress: '90%' })

      const fallbackContent = page.excerpt
        ? page.method === 'search'
          ? `> ${t('record.mark.link.searchExcerpt')}\n>\n> ${page.excerpt}`
          : page.excerpt
        : ''
      const useBrowserContent = !!browserPage && !localizedImages.contentMarkdown
      const savedUrl = useBrowserContent ? (browserPage?.url || targetUrl) : (page.canonicalUrl || page.finalUrl || targetUrl)
      const content = localizedImages.contentMarkdown || (useBrowserContent ? (browserPage?.text || '') : fallbackContent)
      
      // 保存到数据库
      const result = await insertMark({
        tagId: selectedTagId,
        type: 'link', 
        desc: useBrowserContent ? (browserPage?.title || page.title) : page.title,
        content: content,
        url: savedUrl,
      });
      shouldCleanupAssets = false
      const markId = Number(result.lastInsertId || 0) || null
      await completeRecord({
        markId,
        tagId: selectedTagId,
        typeLabel: t('record.mark.type.link'),
      })

      if (page.status !== 'success' && !useBrowserContent) {
        toast({
          mobile: true,
          title: t('record.mark.link.savedPartialTitle'),
          description: page.method === 'search'
            ? t('record.mark.link.savedFromSearch')
            : t(`record.mark.link.captureStatus.${page.status}`),
        })
      }
      
      setUrl('');
      setOpen(false);
      
    } catch (error) {
      if (shouldCleanupAssets) {
        await removeLinkAssetGroup(queueId)
      }
      console.error('Error crawling page:', error);
      toast({
        title: t('common.error'),
        description: error instanceof Error ? error.message : t('record.capture.linkFetchFailed'),
        variant: 'destructive',
      })
    } finally {
      removeQueue(queueId);
      setLoading(false);
    }
  }

  return (
    <>
      {isMobile ? (
        <Drawer open={open} onOpenChange={handleOpenChange}>
          <DrawerTrigger asChild>
            <TooltipButton shortcut={shortcut} icon={<Link />} tooltipText={t('record.mark.type.link') || '链接'} />
          </DrawerTrigger>
          <DrawerContent onOpenAutoFocus={event => {
            event.preventDefault()
            urlInput.current?.focus({ preventScroll: true })
          }} onEscapeKeyDown={event => { if (creatingTag) event.preventDefault() }}>
            <DrawerHeader className="[.mobile-keyboard-open_&]:py-2">
              <DrawerTitle>{t('record.mark.link.title') || '链接记录'}</DrawerTitle>
              <DrawerDescription className="[.mobile-keyboard-open_&]:sr-only">
                {t('record.mark.link.description') || '输入网页链接，系统将自动爬取页面内容并保存'}
              </DrawerDescription>
            </DrawerHeader>
            <div className="space-y-4 px-4">
              <RecordSaveTarget
                mobile
                selectedTagId={selectedTagId}
                tags={tags}
                onTagChange={setSelectedTagId}
                disabled={loading}
                onCreatingChange={setCreatingTag}
              />
              <div className="relative">
                <Input
                  placeholder="https://example.com"
                  ref={urlInput}
                  aria-label={t('record.mark.detail.linkUrl')}
                  enterKeyHint="done"
                  onKeyDown={event => {
                    if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                      event.preventDefault()
                      event.currentTarget.blur()
                    }
                  }}
                  inputMode="url"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  value={url}
                  onChange={event => { ++clipboardRequest.current; setUrl(event.target.value) }}
                  disabled={loading}
                  className="pr-10"
                />
                {url && !loading && (
                  <button
                    aria-label={t('search.clear')}
                    onPointerDown={event => event.preventDefault()}
                    onClick={handleClear}
                    className="absolute right-0 grid place-items-center top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-600 transition-colors"
                  >
                    <CircleX className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
            <DrawerFooter className="items-center justify-between gap-3 [.mobile-keyboard-open_&]:flex-row [.mobile-keyboard-open_&]:py-2">
              <div className="flex min-w-0 items-center gap-2">
                <Checkbox
                  id="auto-read-clipboard-mobile"
                  checked={autoReadClipboard}
                  onCheckedChange={(checked) => handleAutoReadChange(checked === true)}
                  disabled={loading}
                />
                <Label
                  htmlFor="auto-read-clipboard-mobile"
                  className="text-sm cursor-pointer"
                >
                  {t('record.mark.link.autoReadClipboard') || '自动读取剪贴板链接'}
                </Label>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  type="submit"
                  onClick={handleSuccess}
                  disabled={!url.trim() || loading || creatingTag || !tags.some(tag => tag.id === selectedTagId)}
                >
                  {loading ? t('common.saving') : t('record.mark.link.save')}
                </Button>
              </div>
            </DrawerFooter>
          </DrawerContent>
        </Drawer>
      ) : (
        <Dialog open={open} onOpenChange={handleOpenChange}>
          {browserToolbar ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="inline-flex shrink-0">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t('tabContext.browserSaveRecord')}
                    disabled={!pageUrl}
                    onClick={() => void handleOpen()}
                  >
                    <Link data-icon="inline-start" />
                  </Button>
                </span>
              </TooltipTrigger>
              <TooltipContent side="top">{t('tabContext.browserSaveRecord')}</TooltipContent>
            </Tooltip>
          ) : (
            <DialogTrigger asChild>
              <TooltipButton shortcut={shortcut} icon={<Link />} tooltipText={t('record.mark.type.link') || '链接'} />
            </DialogTrigger>
          )}
          <DialogContent onEscapeKeyDown={event => { if (creatingTag) event.preventDefault() }} className="min-w-full md:min-w-[500px]">
            <DialogHeader>
              <DialogTitle>{t('record.mark.link.title') || '链接记录'}</DialogTitle>
              <DialogDescription>
                {t('record.mark.link.description') || '输入网页链接，系统将自动爬取页面内容并保存'}
              </DialogDescription>
            </DialogHeader>
            <RecordSaveTarget
              selectedTagId={selectedTagId}
              tags={tags}
              onTagChange={setSelectedTagId}
              disabled={loading}
              onCreatingChange={setCreatingTag}
            />
            <div className="relative">
              <Input
                placeholder="https://example.com"
                value={url}
                onChange={event => { ++clipboardRequest.current; setUrl(event.target.value) }}
                disabled={loading}
                className="pr-10"
              />
              {url && !loading && (
                <button
                  onClick={handleClear}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-600 transition-colors"
                >
                  <CircleX className="w-4 h-4" />
                </button>
              )}
            </div>
            <DialogFooter className="flex items-center gap-4">
              {!browserToolbar && <div className="flex items-center gap-2">
                <Checkbox
                  id="auto-read-clipboard"
                  checked={autoReadClipboard}
                  onCheckedChange={(checked) => handleAutoReadChange(checked === true)}
                  disabled={loading}
                />
                <Label
                  htmlFor="auto-read-clipboard"
                  className="text-sm cursor-pointer"
                >
                  {t('record.mark.link.autoReadClipboard') || '自动读取剪贴板链接'}
                </Label>
              </div>}
              <div className="ml-auto flex items-center gap-4">
                <p className="text-sm text-zinc-500">
                  {loading ? '正在爬取页面内容...' : ''}
                </p>
                <Button
                  type="submit"
                  onClick={handleSuccess}
                  disabled={!url || loading || creatingTag}
                >
                  {loading ? '处理中...' : (t('record.mark.link.save') || '保存')}
                </Button>
              </div>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  )
}
