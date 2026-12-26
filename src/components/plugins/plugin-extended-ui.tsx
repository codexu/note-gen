'use client'

import { PluginKanban } from './plugin-kanban'
import { PluginArticlePreview } from './plugin-article-preview'

import type { PluginExtendedUiBlock, PluginUiBlock } from '@notegen/plugin-api'
import type { ReactNode } from 'react'
import { useMemo, useState } from 'react'
import MarkdownIt from 'markdown-it'
import { Badge } from '@/components/ui/badge'
import { Empty, EmptyHeader, EmptyTitle, EmptyDescription, EmptyMedia } from '@/components/ui/empty'
import { Spinner } from '@/components/ui/spinner'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
import { ChevronRight } from 'lucide-react'
import { PluginAction } from './plugin-action'
import { PluginIcon } from './plugin-icon'
import { PluginItemList } from './plugin-item-list'
import { usePluginSettingsLayout } from './plugin-settings-layout'
import { Item, ItemActions, ItemContent, ItemTitle } from '@/components/ui/item'
import { SettingSection } from '@/app/core/setting/components/setting-base'
import { cn } from '@/lib/utils'

const markdown = new MarkdownIt({ html: false, linkify: false, typographer: false })
// Plugin content must not load remote images or executable HTML. Links remain
// text: external navigation belongs to an explicit, permission-checked action.
markdown.disable(['image', 'link', 'autolink'])
function Markdown({ text }: { text: string }) {
  const html = useMemo(() => markdown.render(text), [text])
  return <div className="prose prose-sm min-w-0 max-w-none break-words text-foreground" dangerouslySetInnerHTML={{ __html: html }} />
}

export function PluginExtendedUi({ block, scope, render, compact = false }: {
  block: Exclude<PluginExtendedUiBlock, { type: 'embedded-view' }>; scope: string; compact?: boolean; render: (blocks: readonly PluginUiBlock[]) => ReactNode
}) {
  const settingsLayout = usePluginSettingsLayout()
  const [selectedTab, setSelectedTab] = useState('')
  if (block.type === 'document-preview') return <PluginArticlePreview block={block} scope={scope} />
  if (block.type === 'kanban') return <PluginKanban block={block} scope={scope} />
  if (block.type === 'item-list') return <PluginItemList block={block} scope={scope} />
  if (block.type === 'markdown') return <Markdown text={block.text} />
  if (block.type === 'badge') return <Badge variant={block.tone ?? 'secondary'}>{block.text}</Badge>
  if (block.type === 'loading') return <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner />{block.label}</div>
  if (block.type === 'empty') return <Empty><EmptyHeader>{block.icon ? <EmptyMedia variant="icon"><PluginIcon name={block.icon} /></EmptyMedia> : null}<EmptyTitle>{block.title}</EmptyTitle>{block.description ? <EmptyDescription>{block.description}</EmptyDescription> : null}</EmptyHeader></Empty>
  if (block.type === 'toolbar' && settingsLayout) return <Item variant="outline" role="toolbar" aria-label={block.label}>
    <ItemContent className="min-w-0"><ItemTitle>{block.label}</ItemTitle></ItemContent>
    <ItemActions className="ml-auto flex-wrap">{block.actions.map(action => <PluginAction key={action.id} command={action.command} argument={action.argument} confirmation={action.confirmation} label={action.label} size={action.iconOnly ? 'icon-sm' : 'sm'} disabled={action.disabled} variant={action.variant ?? 'outline'}>{action.icon ? <PluginIcon name={action.icon} data-icon="inline-start" /> : null}{action.iconOnly ? null : action.label}</PluginAction>)}</ItemActions>
  </Item>
  if (block.type === 'toolbar') return <div role="toolbar" aria-label={block.label} className={cn("flex items-center gap-1", !compact && "flex-wrap")}>{block.actions.map(action => <PluginAction key={action.id} command={action.command} argument={action.argument} confirmation={action.confirmation} label={action.label} size={action.iconOnly ? 'icon-sm' : 'sm'} disabled={action.disabled} variant={action.variant ?? 'ghost'}>{action.icon ? <PluginIcon name={action.icon} data-icon="inline-start" /> : null}{action.iconOnly ? null : action.label}</PluginAction>)}</div>
  if (block.type === 'layout') {
    const toolbarRow = block.direction === 'row' && block.blocks.some(child => child.type === 'toolbar')
    return <div className={cn(
      'flex min-w-0 [&>*]:min-w-0',
      block.direction === 'row' ? 'flex-row flex-wrap' : 'flex-col',
      block.direction === 'row' && (toolbarRow ? 'items-center' : 'items-start'),
      block.gap === 'small' ? 'gap-1' : block.gap === 'large' ? 'gap-6' : 'gap-3',
    )}>{render(block.blocks)}</div>
  }
  if (block.type === 'section') {
    if (!block.collapsible && settingsLayout) return <SettingSection title={block.title}>{render(block.blocks)}</SettingSection>
    const list = block.blocks.length === 1 ? block.blocks[0] : undefined
    if (!settingsLayout && list?.type === 'item-list' && list.compact) {
      const heading = <>
        <span className="min-w-0 truncate text-[13px] font-semibold">{block.title}</span>
        <span className="rounded-md bg-muted px-1.5 text-[11px] font-medium leading-[18px] text-muted-foreground tabular-nums">{list.items.length}</span>
      </>
      if (!block.collapsible) return <section className="min-w-0">
        <h3 className="mb-1 flex items-center gap-2 px-1 py-1">{heading}</h3>
        {render(block.blocks)}
      </section>
      return <Collapsible defaultOpen={block.defaultOpen ?? true} className="min-w-0">
        <CollapsibleTrigger asChild>
          <Button type="button" variant="ghost" size="sm" className="group w-full justify-start gap-2 px-1.5">
            {heading}
            <ChevronRight className="ml-auto text-muted-foreground transition-transform group-data-[state=open]:rotate-90 motion-reduce:transition-none" />
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="pt-1">{render(block.blocks)}</CollapsibleContent>
      </Collapsible>
    }
    if (!block.collapsible) return <section className="flex min-w-0 flex-col gap-2"><h3 className="text-sm font-medium">{block.title}</h3>{render(block.blocks)}</section>
    return <Collapsible defaultOpen={block.defaultOpen ?? true}><CollapsibleTrigger asChild><Button type="button" variant="ghost" size="sm" className="group"><ChevronRight className="transition-transform group-data-[state=open]:rotate-90" />{block.title}</Button></CollapsibleTrigger><CollapsibleContent className="flex flex-col gap-2">{render(block.blocks)}</CollapsibleContent></Collapsible>
  }
  return <Tabs value={block.tabs.some(tab => tab.id === selectedTab) ? selectedTab : block.tabs[0].id} onValueChange={setSelectedTab}><TabsList aria-label={block.label}>{block.tabs.map(tab => <TabsTrigger key={tab.id} value={tab.id}>{tab.label}</TabsTrigger>)}</TabsList>{block.tabs.map(tab => <TabsContent key={tab.id} value={tab.id}>{render(tab.blocks)}</TabsContent>)}</Tabs>
}
