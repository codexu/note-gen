'use client'

import { Focus, GripVertical, ImageIcon, Slash, Table2, TextCursorInput, TextSelect } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from '@/components/ui/item'
import { Switch } from '@/components/ui/switch'
import useSettingStore from '@/stores/setting'
import { SettingSection } from '../components/setting-base'

const modes = [
  { key: 'typewriterMode', Icon: TextCursorInput },
  { key: 'writingFocusMode', Icon: Focus },
] as const

const tools = [
  { key: 'showSelectionToolbar', Icon: TextSelect },
  { key: 'enableSlashCommand', Icon: Slash },
  { key: 'showBlockHandle', Icon: GripVertical },
  { key: 'showImageToolbar', Icon: ImageIcon },
  { key: 'showTableToolbar', Icon: Table2 },
] as const

type EditorToggle = (typeof modes)[number] | (typeof tools)[number]

function EditorSwitches({ items }: { items: readonly EditorToggle[] }) {
  const t = useTranslations('settings.editor')
  const settings = useSettingStore()
  return items.map(({ key, Icon }) => (
    <Item key={key} variant="outline">
      <ItemMedia variant="icon"><Icon /></ItemMedia>
      <ItemContent>
        <ItemTitle>{t(`${key}.title`)}</ItemTitle>
        <ItemDescription>{t(`${key}.desc`)}</ItemDescription>
      </ItemContent>
      <ItemActions className="mobile-setting-inline-action">
        <Switch checked={settings[key]} aria-label={t(`${key}.title`)}
          onCheckedChange={enabled => void settings.setEditorToggle(key, enabled)
            .catch(() => toast.error(t('stats.saveError')))} />
      </ItemActions>
    </Item>
  ))
}

export function WritingModes() {
  return <EditorSwitches items={modes} />
}

export function EditorTools({ mobile = false }: { mobile?: boolean }) {
  const t = useTranslations('settings.editor.tools')
  return (
    <SettingSection title={t('title')} desc={t('desc')}>
      <ItemGroup>
        <EditorSwitches items={mobile ? tools.filter(tool => tool.key !== 'showBlockHandle') : tools} />
      </ItemGroup>
    </SettingSection>
  )
}
