'use client'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import {
  CheckSquare,
  ChevronLeft,
  Keyboard,
  ChevronDown,
  Code2,
  Database,
  Heading1,
  Heading2,
  Heading3,
  ImagePlus,
  GitBranch,
  GitCommit,
  Calendar,
  Layers,
  List,
  ListOrdered,
  Map,
  Minus,
  MoreHorizontal,
  Pilcrow,
  PieChart,
  Plus,
  Quote,
  Sigma,
  Sparkles,
  Table2,
  Workflow,
} from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useTranslations } from 'next-intl'
import { useInputsChanged } from '@/hooks/use-inputs-changed'

type MobileWritingToolbarMenu = 'root' | 'ai' | 'title' | 'list' | 'block' | 'math' | 'diagram'

interface MobileWritingToolbarProps {
  activeActions: string[]
  onAction: (action: string) => void
  recordHost: boolean
  showMenus: boolean
  onDismiss: () => void
  children: ReactNode
  trailing?: ReactNode
}

type ToolbarItem =
  | {
      kind: 'menu'
      menu: Exclude<MobileWritingToolbarMenu, 'root'>
      icon: typeof Plus
    }
  | {
      kind: 'action'
      action: string
      icon: typeof Plus
    }

const ROOT_ITEMS: ToolbarItem[] = [
  { kind: 'menu', menu: 'ai', icon: Sparkles },
  { kind: 'menu', menu: 'title', icon: Heading2 },
  { kind: 'menu', menu: 'list', icon: List },
  { kind: 'menu', menu: 'block', icon: Plus },
  { kind: 'menu', menu: 'math', icon: Sigma },
  { kind: 'menu', menu: 'diagram', icon: Workflow },
  { kind: 'action', action: 'open-mobile-more', icon: MoreHorizontal },
]

const RECORD_ROOT_ITEMS = ROOT_ITEMS.filter(item => item.kind !== 'menu' || item.menu !== 'ai')

const SECONDARY_ITEMS: Record<Exclude<MobileWritingToolbarMenu, 'root'>, ToolbarItem[]> = {
  ai: [
    { kind: 'action', action: 'ai-continue', icon: Sparkles },
    { kind: 'action', action: 'ai-generate-section', icon: Sparkles },
    { kind: 'action', action: 'ai-generate-summary', icon: Sparkles },
    { kind: 'action', action: 'open-ai-custom', icon: Sparkles },
  ],
  title: [
    { kind: 'action', action: 'format-paragraph', icon: Pilcrow },
    { kind: 'action', action: 'format-heading-1', icon: Heading1 },
    { kind: 'action', action: 'format-heading-2', icon: Heading2 },
    { kind: 'action', action: 'format-heading-3', icon: Heading3 },
  ],
  list: [
    { kind: 'action', action: 'insert-bullet-list', icon: List },
    { kind: 'action', action: 'insert-ordered-list', icon: ListOrdered },
    { kind: 'action', action: 'insert-task-list', icon: CheckSquare },
  ],
  block: [
    { kind: 'action', action: 'insert-blockquote', icon: Quote },
    { kind: 'action', action: 'insert-code-block', icon: Code2 },
    { kind: 'action', action: 'insert-horizontal-rule', icon: Minus },
    { kind: 'action', action: 'insert-image', icon: ImagePlus },
    { kind: 'action', action: 'insert-table', icon: Table2 },
  ],
  math: [
    { kind: 'action', action: 'insert-inline-math', icon: Sigma },
    { kind: 'action', action: 'insert-block-math', icon: Sigma },
  ],
  diagram: [
    { kind: 'action', action: 'insert-mermaid-flowchart', icon: GitBranch },
    { kind: 'action', action: 'insert-mermaid-sequence', icon: GitCommit },
    { kind: 'action', action: 'insert-mermaid-gantt', icon: Calendar },
    { kind: 'action', action: 'insert-mermaid-class', icon: Layers },
    { kind: 'action', action: 'insert-mermaid-state', icon: Workflow },
    { kind: 'action', action: 'insert-mermaid-pie', icon: PieChart },
    { kind: 'action', action: 'insert-mermaid-er', icon: Database },
    { kind: 'action', action: 'insert-mermaid-journey', icon: Map },
  ],
}

export function MobileWritingToolbar({
  activeActions,
  onAction,
  recordHost,
  showMenus,
  onDismiss,
  children,
  trailing,
}: MobileWritingToolbarProps) {
  const t = useTranslations('mobile.editorTools')
  const [activeMenu, setActiveMenu] = useState<MobileWritingToolbarMenu>('root')
  if (useInputsChanged([showMenus]) && activeMenu !== 'root') setActiveMenu('root')
  const root = activeMenu === 'root'
  const items = !showMenus ? [] : root
    ? recordHost ? RECORD_ROOT_ITEMS : ROOT_ITEMS
    : SECONDARY_ITEMS[activeMenu]

  return (
    <div
      role="toolbar"
      aria-label={t('toolbar')}
      data-editor-accessory=""
      data-swipe-back-ignore
      className="mobile-writing-toolbar flex min-w-0 shrink-0 items-center gap-1 border-t border-border/70 bg-background px-1"
      onPointerDown={event => {
        if (event.isPrimary && event.button === 0) event.preventDefault()
      }}
      onMouseDown={event => event.preventDefault()}
    >
      {!root && (
        <Button type="button" variant="ghost" size="icon" className="size-11 shrink-0"
          aria-label={t('back')} onClick={() => setActiveMenu('root')}>
          <ChevronLeft aria-hidden />
        </Button>
      )}
      <div
        key={activeMenu}
        className="mobile-writing-toolbar-track scrollbar-hide flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto overflow-y-hidden"
      >
        {root && children}
        {root && showMenus && <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-border" />}
        {items.map(item => {
          const Icon = item.icon
          const key = item.kind === 'menu' ? item.menu : item.action
          const selected = item.kind === 'menu'
            ? SECONDARY_ITEMS[item.menu].some(child => child.kind === 'action' && activeActions.includes(child.action))
            : activeActions.includes(item.action)
          return (
            <Button
              key={key}
              type="button"
              variant="ghost"
              size={root ? 'icon' : 'sm'}
              className={cn('h-11 min-w-11 shrink-0 rounded-lg text-xs active:bg-muted',
                selected && 'bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary')}
              aria-label={t(key)}
              title={t(key)}
              aria-pressed={!root && (activeMenu === 'title' || activeMenu === 'list') ? selected : undefined}
              onClick={() => {
                if (item.kind === 'menu') {
                  setActiveMenu(item.menu)
                } else {
                  onAction(item.action)
                  setActiveMenu('root')
                }
              }}
            >
              <Icon aria-hidden />
              {!root && <span>{t(key)}</span>}
            </Button>
          )
        })}
        {root && trailing}
      </div>
      <div className="shrink-0 border-s border-border/70 ps-1">
        <Button
          type="button" variant="ghost" size="icon" className="size-11 flex-col gap-0 rounded-lg"
          aria-label={t('dismiss')} title={t('dismiss')} onClick={onDismiss}
        >
          <Keyboard aria-hidden className="size-[19px]" />
          <ChevronDown aria-hidden className="-mt-1 size-3" />
        </Button>
      </div>
    </div>
  )
}

export default MobileWritingToolbar
