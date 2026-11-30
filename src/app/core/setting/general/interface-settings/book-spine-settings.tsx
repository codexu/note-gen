'use client'

// Fork（almanac ALMNC-101）：設定 › 外觀 › 滑動書背窗格（只在 V3 顯示）。改了立即生效，存在這台電腦。
import { useEffect, useId, useState } from 'react'
import { useTranslations } from 'next-intl'
import { BookOpen } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@/components/ui/item'
import { Switch } from '@/components/ui/switch'
import {
  BOOK_SPINE_WIDTH_MAX,
  BOOK_SPINE_WIDTH_MIN,
  clampBookSpineWidth,
  useBookSpineStore,
  type BookSpineSettings as Settings,
} from '@/stores/book-spine'

type ToggleKey = 'enabled' | 'showActiveSpine' | 'hideTabBar' | 'sidebarOpensPane'

function ToggleRow({ setting, label, desc }: { setting: ToggleKey, label: string, desc?: string }) {
  const id = useId()
  const checked = useBookSpineStore(state => state[setting])
  const update = useBookSpineStore(state => state.update)
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <label htmlFor={id} className="text-sm">{label}</label>
        {desc && <p className="text-xs text-muted-foreground">{desc}</p>}
      </div>
      <Switch id={id} checked={checked} onCheckedChange={value => update({ [setting]: value } as Partial<Settings>)} />
    </div>
  )
}

function WidthRow({ label, desc }: { label: string, desc: string }) {
  const id = useId()
  const width = useBookSpineStore(state => state.width)
  const update = useBookSpineStore(state => state.update)
  const [draft, setDraft] = useState(String(width))
  useEffect(() => setDraft(String(width)), [width])
  const commit = () => {
    const value = clampBookSpineWidth(Number(draft))
    update({ width: value })
    setDraft(String(value))
  }
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <label htmlFor={id} className="text-sm">{label}</label>
        <p className="text-xs text-muted-foreground">{desc}</p>
      </div>
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        min={BOOK_SPINE_WIDTH_MIN}
        max={BOOK_SPINE_WIDTH_MAX}
        step={1}
        className="h-8 w-20"
        value={draft}
        onChange={event => {
          setDraft(event.target.value)
          const value = Number(event.target.value)
          // 打到一半（例如先打 4 再打 0）不要立刻夾成最小值，合法時才即時套用
          if (value >= BOOK_SPINE_WIDTH_MIN && value <= BOOK_SPINE_WIDTH_MAX) update({ width: Math.round(value) })
        }}
        onBlur={commit}
        onKeyDown={event => { if (event.key === 'Enter') commit() }}
      />
    </div>
  )
}

export function BookSpineSettings() {
  const t = useTranslations('settings.general.interface.bookSpine')
  return (
    <Item variant="outline">
      <ItemMedia variant="icon"><BookOpen /></ItemMedia>
      <ItemContent>
        <ItemTitle>{t('title')}</ItemTitle>
        <ItemDescription>{t('desc')}</ItemDescription>
        <div className="mt-2 flex flex-col gap-3">
          <ToggleRow setting="enabled" label={t('enabled')} />
          <WidthRow label={t('width')} desc={t('widthDesc')} />
          <ToggleRow setting="showActiveSpine" label={t('showActiveSpine')} />
          <ToggleRow setting="hideTabBar" label={t('hideTabBar')} desc={t('hideTabBarDesc')} />
          <ToggleRow setting="sidebarOpensPane" label={t('sidebarOpensPane')} desc={t('sidebarOpensPaneDesc')} />
        </div>
      </ItemContent>
    </Item>
  )
}
