'use client'

// Fork（almanac ALMNC-101）：V3 編輯區的滑動書背窗格（比照 RemNote「Sliding Book-Spine Panes」）。
// 兩個以上窗格並排時，非作用中的收成一條條直排標題的書背：作用中窗格左邊的堆在左側、右邊的堆在右側，
// 點書背滑開成為作用中。每個窗格裡面仍是自己的文件切換器（ALMNC-97），兩者互不干擾。
// 關閉滑動模式時改回一般並排（可拖曳調整寬度），窗格與分頁都不變。只有一個窗格時版面不變。
// 窗格內容一律以 groupId 為 key 留在同一個位置，切換書背不會重新掛載編輯器。
import { Fragment, type ReactNode } from 'react'
import { Plus, X } from 'lucide-react'
import { useTranslations } from 'next-intl'
import type { Layout } from 'react-resizable-panels'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import { cn } from '@/lib/utils'
import type { BookSpineSettings } from '@/stores/book-spine'
import type { EditorWorkspaceLayout } from './editor-group-layout'
import { paneIds } from './book-spine-layout'

const SLIDE = 'flex-grow 240ms cubic-bezier(0.22, 1, 0.36, 1)'

export interface BookSpinePanesProps {
  layout: EditorWorkspaceLayout
  /** 每個窗格（groupId）目前文件的標題，顯示在書背上。 */
  titles: Record<string, string>
  settings: BookSpineSettings
  onActivate: (groupId: string) => void
  onClose: (groupId: string) => void
  onNew: () => void
  renderPane: (groupId: string) => ReactNode
  /** 一般並排模式拖曳調整寬度後，依窗格順序回報百分比。 */
  onLayoutChanged: (sizes: number[]) => void
}

export function BookSpinePanes({ layout, titles, settings, onActivate, onClose, onNew, renderPane, onLayoutChanged }: BookSpinePanesProps) {
  const t = useTranslations('editor.bookSpine')
  const ids = paneIds(layout)
  const activeId = ids.includes(layout.activeGroupId) ? layout.activeGroupId : ids[0]

  if (ids.length > 1 && !settings.enabled) {
    const sizes = layout.root.type === 'split' ? layout.root.sizes : []
    return (
      <ResizablePanelGroup
        orientation="horizontal"
        onLayoutChanged={(next: Layout) => onLayoutChanged(ids.map(id => next[id] ?? 0))}
      >
        {ids.map((id, index) => (
          <Fragment key={id}>
            {index > 0 && <ResizableHandle />}
            <ResizablePanel id={id} defaultSize={`${sizes[index] ?? 100 / ids.length}%`}>
              {renderPane(id)}
            </ResizablePanel>
          </Fragment>
        ))}
      </ResizablePanelGroup>
    )
  }

  const spines = ids.length > 1
  const showSpine = (id: string) => spines && (id !== activeId || settings.showActiveSpine)
  // 「+」放在最右邊那條書背的底部
  const newHost = [...ids].reverse().find(showSpine)

  return (
    <div className="relative flex h-full min-h-0 min-w-0 flex-1 overflow-hidden" data-book-spines={spines || undefined}>
      {ids.map(id => {
        const expanded = id === activeId
        const spine = showSpine(id)
        const title = titles[id] || t('untitled')
        return (
          <div
            key={id}
            className="flex h-full min-h-0 min-w-0 overflow-hidden motion-reduce:!transition-none"
            style={{
              flexGrow: expanded ? 1 : 0,
              flexShrink: expanded ? 1 : 0,
              flexBasis: spine ? settings.width : 0,
              transition: spines ? SLIDE : undefined,
            }}
          >
            {spine && (
              <div
                className={cn(
                  'flex h-full shrink-0 flex-col items-center gap-1 border-r border-border py-1 font-sans',
                  expanded ? 'bg-background text-foreground shadow-[inset_2px_0_0_var(--primary)]' : 'bg-muted text-muted-foreground',
                )}
                style={{ width: settings.width }}
              >
                <button
                  type="button"
                  aria-label={t('close', { name: title })}
                  title={t('close', { name: title })}
                  className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  onClick={() => onClose(id)}
                >
                  <X className="size-3.5" aria-hidden />
                </button>
                <button
                  type="button"
                  aria-label={t('expand', { name: title })}
                  aria-current={expanded ? 'true' : undefined}
                  title={title}
                  className={cn(
                    'min-h-0 w-full flex-1 overflow-hidden text-ellipsis whitespace-nowrap rounded px-0.5 py-2 text-left text-xs [writing-mode:vertical-rl]',
                    'transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none',
                    expanded && 'font-medium text-primary',
                  )}
                  onClick={() => { if (!expanded) onActivate(id) }}
                >
                  {title}
                </button>
                {id === newHost && (
                  <button
                    type="button"
                    aria-label={t('newPane')}
                    title={t('newPane')}
                    className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    onClick={onNew}
                  >
                    <Plus className="size-4" aria-hidden />
                  </button>
                )}
              </div>
            )}
            <div className="flex h-full min-h-0 min-w-0 flex-1" hidden={!expanded}>
              {renderPane(id)}
            </div>
          </div>
        )
      })}
    </div>
  )
}
