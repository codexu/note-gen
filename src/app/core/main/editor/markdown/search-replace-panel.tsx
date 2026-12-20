'use client'

import { Editor } from '@tiptap/react'
import { TextSelection } from '@tiptap/pm/state'
import { useTranslations } from 'next-intl'
import { useState, useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { Search, X, ChevronDown, ChevronUp, Replace } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from '@/components/ui/drawer'
import { isMobileDevice } from '@/lib/check'

interface SearchReplacePanelProps {
  editor: Editor
  readOnly?: boolean
  open: boolean
  focusRequest: number
  onOpenChange: (open: boolean) => void
}

// 获取搜索替换存储的辅助函数
function getSearchAndReplaceStorage(editor: Editor) {
  return editor.storage.searchAndReplace
}

// 辅助函数来运行搜索替换命令
// 直接触发 transaction 来更新插件状态
function setSearchTerm(editor: Editor, term: string) {
  try {
    const storage = getSearchAndReplaceStorage(editor)
    if (storage) {
      storage.searchTerm = term
      editor.view.dispatch(editor.state.tr)
    }
  } catch {
    // 忽略错误
  }
}

function setSearchCaseSensitive(editor: Editor, value: boolean) {
  try {
    const storage = getSearchAndReplaceStorage(editor)
    if (storage) {
      storage.caseSensitive = value
    }
  } catch {
    // 忽略错误
  }
}

function nextResult(editor: Editor) {
  if (editor.isDestroyed) return
  try {
    const storage = getSearchAndReplaceStorage(editor)
    if (storage && storage.results.length > 0) {
      const nextIndex = storage.resultIndex + 1
      storage.resultIndex = nextIndex >= storage.results.length ? 0 : nextIndex

      const result = storage.results[storage.resultIndex]
      if (result) {
        const sel = TextSelection.near(editor.state.doc.resolve(result.from))
        editor.view.dispatch(
          editor.state.tr.setSelection(sel)
        )
        const documentSnapshot = editor.state.doc
        setTimeout(() => {
          if (editor.isDestroyed || editor.state.doc !== documentSnapshot || result.from > documentSnapshot.content.size) return
          const domPos = editor.view.domAtPos(result.from)
          if (domPos.node instanceof Element) {
            domPos.node.scrollIntoView({ behavior: 'smooth', block: 'center' })
          } else if (domPos.node.parentElement) {
            domPos.node.parentElement.scrollIntoView({ behavior: 'smooth', block: 'center' })
          }
        }, 0)
      }
    }
  } catch {
    // 忽略错误
  }
}

function prevResult(editor: Editor) {
  if (editor.isDestroyed) return
  try {
    const storage = getSearchAndReplaceStorage(editor)
    if (storage && storage.results.length > 0) {
      const prevIndex = storage.resultIndex - 1
      storage.resultIndex = prevIndex < 0 ? storage.results.length - 1 : prevIndex

      const result = storage.results[storage.resultIndex]
      if (result) {
        const sel = TextSelection.near(editor.state.doc.resolve(result.from))
        editor.view.dispatch(
          editor.state.tr.setSelection(sel)
        )
        const documentSnapshot = editor.state.doc
        setTimeout(() => {
          if (editor.isDestroyed || editor.state.doc !== documentSnapshot || result.from > documentSnapshot.content.size) return
          const domPos = editor.view.domAtPos(result.from)
          if (domPos.node instanceof Element) {
            domPos.node.scrollIntoView({ behavior: 'smooth', block: 'center' })
          } else if (domPos.node.parentElement) {
            domPos.node.parentElement.scrollIntoView({ behavior: 'smooth', block: 'center' })
          }
        }, 0)
      }
    }
  } catch {
    // 忽略错误
  }
}

function replaceCurrent(editor: Editor, replacement: string) {
  if (!editor.isEditable) return
  const storage = getSearchAndReplaceStorage(editor)
  const result = storage?.results[storage.resultIndex]
  if (!result) return
  editor.view.dispatch(editor.state.tr.insertText(replacement, result.from, result.to))
}

function replaceAll(editor: Editor, replacement: string) {
  if (!editor.isEditable) return
  const storage = getSearchAndReplaceStorage(editor)
  if (!storage?.results.length) return
  const transaction = editor.state.tr
  for (const { from, to } of [...storage.results].reverse()) {
    transaction.insertText(replacement, from, to)
  }
  editor.view.dispatch(transaction)
}

// 直接清除搜索状态
function clearSearch(editor: Editor) {
  try {
    const storage = getSearchAndReplaceStorage(editor)
    if (storage) {
      storage.searchTerm = ''
      storage.results = []
      storage.resultIndex = 0
      editor.view.dispatch(editor.state.tr)
    }
  } catch {
    // 忽略错误
  }
}

export function SearchReplacePanel({ editor, readOnly = false, open, focusRequest, onOpenChange }: SearchReplacePanelProps) {
  const t = useTranslations('editor.controls')
  const panelRef = useRef<HTMLDivElement>(null)
  const [searchText, setSearchText] = useState('')
  const [replaceText, setReplaceText] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [resultCount, setResultCount] = useState(0)
  const [currentIndex, setCurrentIndex] = useState(0)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const closeFocusFrameRef = useRef<number | null>(null)
  const resultTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => {
    if (closeFocusFrameRef.current !== null) cancelAnimationFrame(closeFocusFrameRef.current)
    if (resultTimerRef.current !== null) clearTimeout(resultTimerRef.current)
  }, [editor])
  const isMobile = isMobileDevice()

  const focusSearchInput = useCallback(() => {
    searchInputRef.current?.focus()
    searchInputRef.current?.select()
  }, [])

  // 更新搜索结果计数
  const updateResults = useCallback(() => {
    if (!editor) {
      setResultCount(0)
      setCurrentIndex(0)
      return
    }

    const storage = getSearchAndReplaceStorage(editor)
    const results = storage?.results || []
    const activeSearchTerm = storage?.searchTerm || ''
    setSearchText(current => current === activeSearchTerm ? current : activeSearchTerm)

    if (!activeSearchTerm) {
      setResultCount(0)
      setCurrentIndex(0)
      return
    }

    setResultCount(results.length)
    setCurrentIndex(storage?.resultIndex || 0)
  }, [editor])

  // 监听编辑器状态变化
  useEffect(() => {
    if (!editor || !open) return

    const handleUpdate = () => {
      updateResults()
    }

    editor.on('transaction', handleUpdate)
    return () => {
      editor.off('transaction', handleUpdate)
    }
  }, [editor, open, updateResults])

  useEffect(() => {
    if (!editor || !open) return
    const frame = requestAnimationFrame(() => {
      const storage = getSearchAndReplaceStorage(editor)
      const activeSearchTerm = storage?.searchTerm || ''
      if (activeSearchTerm) setSearchText(activeSearchTerm)
      updateResults()
    })
    return () => cancelAnimationFrame(frame)
  }, [editor, open, updateResults])

  useEffect(() => {
    if (!open || isMobile) return

    const focusFrame = requestAnimationFrame(focusSearchInput)
    return () => cancelAnimationFrame(focusFrame)
  }, [focusRequest, focusSearchInput, isMobile, open])

  // 替换当前
  const handleReplace = useCallback(() => {
    if (!editor) return
    replaceCurrent(editor, replaceText)
    updateResults()
  }, [editor, replaceText, updateResults])

  // 替换全部
  const handleReplaceAll = useCallback(() => {
    if (!editor) return
    replaceAll(editor, replaceText)
    updateResults()
  }, [editor, replaceText, updateResults])

  // 查找上一个
  const handlePrev = useCallback(() => {
    if (!editor) return
    prevResult(editor)
    updateResults()
  }, [editor, updateResults])

  // 查找下一个
  const handleNext = useCallback(() => {
    if (!editor) return
    nextResult(editor)
    updateResults()
  }, [editor, updateResults])

  // 关闭面板时清除搜索
  const handleClose = useCallback(() => {
    if (editor) {
      clearSearch(editor)
    }
    setSearchText('')
    setReplaceText('')
    onOpenChange(false)

    if (!isMobile) {
      if (closeFocusFrameRef.current !== null) cancelAnimationFrame(closeFocusFrameRef.current)
      closeFocusFrameRef.current = requestAnimationFrame(() => {
        closeFocusFrameRef.current = null
        if (!editor.isDestroyed) editor.commands.focus()
      })
    }
  }, [editor, isMobile, onOpenChange])

  const handleDrawerOpenChange = useCallback((nextOpen: boolean) => {
    if (nextOpen) {
      onOpenChange(true)
      return
    }

    handleClose()
  }, [handleClose, onOpenChange])

  const handleDrawerAnimationEnd = useCallback((drawerOpen: boolean) => {
    if (drawerOpen) focusSearchInput()
  }, [focusSearchInput])

  // 搜索文本变化
  const handleSearchChange = useCallback((value: string) => {
    setSearchText(value)
    if (editor && value) {
      setSearchTerm(editor, value)
    } else if (editor) {
      setSearchTerm(editor, '')
    }
    if (resultTimerRef.current !== null) clearTimeout(resultTimerRef.current)
    resultTimerRef.current = setTimeout(() => {
      resultTimerRef.current = null
      if (!editor.isDestroyed) updateResults()
    }, 0)
  }, [editor, updateResults])

  // 大小写切换
  const handleCaseSensitiveToggle = useCallback(() => {
    const newValue = !caseSensitive
    setCaseSensitive(newValue)
    if (editor) {
      setSearchCaseSensitive(editor, newValue)
      if (searchText) {
        setSearchTerm(editor, searchText)
      }
    }
    updateResults()
  }, [editor, caseSensitive, searchText, updateResults])

  useLayoutEffect(() => {
    const panel = panelRef.current
    if (!open || !panel || isMobile || editor.isDestroyed) return
    const root = editor.view.dom.closest('.editor-scroll-container')
    if (!root) return
    const position = () => {
      const rect = root.getBoundingClientRect()
      panel.style.width = Math.min(416, Math.max(280, rect.width - 24)) + 'px'
      panel.style.right = Math.max(8, window.innerWidth - rect.right + 12) + 'px'
      panel.style.top = Math.max(8, rect.top + 12) + 'px'
    }
    position()
    const observer = new ResizeObserver(position)
    observer.observe(root)
    window.addEventListener('resize', position)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', position)
    }
  }, [editor, isMobile, open])

  if (!open) return null

  const panelContent = (
    <div
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return
        if ((event.metaKey || event.ctrlKey) && event.key === 'f') {
          event.preventDefault()
          event.stopPropagation()
          focusSearchInput()
          return
        }

        if (event.key !== 'Escape') return
        event.preventDefault()
        event.stopPropagation()
        handleClose()
      }}
    >
      <div className="flex items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <Search className="absolute left-2 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <Input
            ref={searchInputRef}
            placeholder={t('search')}
            aria-label={t('search')}
            value={searchText}
            onChange={(e) => handleSearchChange(e.target.value)}
            onKeyDown={(e) => {
              if (!e.nativeEvent.isComposing && e.key === 'Enter') {
                if (e.shiftKey) {
                  handlePrev()
                } else {
                  handleNext()
                }
              }
            }}
            className="pl-8 pr-16"
          />
          <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1 text-xs text-muted-foreground">
            {resultCount > 0 ? (
              <span>
                {currentIndex + 1}/{resultCount}
              </span>
            ) : searchText ? <span role="status">{t('noResult')}</span> : null}
          </div>
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="size-8"
          onClick={handlePrev}
          disabled={resultCount === 0}
          title={t('previous') + ' (Shift+Enter)'}
        >
          <ChevronUp className="w-4 h-4" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="size-8"
          onClick={handleNext}
          disabled={resultCount === 0}
          title={t('next') + ' (Enter)'}
        >
          <ChevronDown className="w-4 h-4" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="size-8"
          onClick={handleClose}
          title={t('close') + ' (Esc)'}
        >
          <X className="w-4 h-4" />
        </Button>
      </div>

      {!readOnly && <div className="flex flex-wrap items-center gap-2 mt-2">
        <div className="relative min-w-0 flex-1">
          <Replace className="absolute left-2 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <Input
            placeholder={t('replacement')}
            aria-label={t('replacement')}
            disabled={readOnly}
            value={replaceText}
            onChange={(e) => setReplaceText(e.target.value)}
            onKeyDown={(e) => {
              if (!e.nativeEvent.isComposing && e.key === 'Enter') {
                if (e.shiftKey) {
                  handleReplaceAll()
                } else {
                  handleReplace()
                }
              }
            }}
            className="pl-8"
          />
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={handleReplace}
          disabled={readOnly || resultCount === 0}
          title={t('replaceOne') + ' (Enter)'}
        >
          {t('replace')}
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={handleReplaceAll}
          disabled={readOnly || resultCount === 0}
          title={t('replaceAll') + ' (Shift+Enter)'}
        >
          {t('all')}
        </Button>
      </div>}

      <div className="flex items-center gap-2 mt-2 pt-1">
        <label className="flex items-center gap-2 rounded-md px-1 py-1 text-xs text-muted-foreground cursor-pointer hover:bg-muted/50">
          <Checkbox
            checked={caseSensitive}
            onCheckedChange={handleCaseSensitiveToggle}
          />
          <span>{t('matchCase')}</span>
        </label>
      </div>
    </div>
  )

  if (isMobile) {
    return (
      <Drawer
        open={open}
        onOpenChange={handleDrawerOpenChange}
        onAnimationEnd={handleDrawerAnimationEnd}
      >
        <DrawerContent className="max-h-[80vh]">
          <DrawerHeader>
            <DrawerTitle>{t('findReplace')}</DrawerTitle>
          </DrawerHeader>
          <div className="px-4 pb-6">
            {panelContent}
          </div>
        </DrawerContent>
      </Drawer>
    )
  }

  return (
    <div ref={panelRef} className="fixed right-4 top-14 z-50 max-w-[calc(100vw-1rem)]">
      <div className="editor-panel p-3">
        {panelContent}
      </div>
    </div>
  )
}
