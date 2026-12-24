'use client'

import { confirm } from '@tauri-apps/plugin-dialog'
import { Database, FileDown, FileText, MessageSquare, Settings2, ShieldCheck, SlidersHorizontal } from 'lucide-react'
import { useTranslations } from 'next-intl'

import { ResponsiveSelect } from '@/components/responsive-select'
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion'
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from '@/components/ui/item'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import useSettingStore, { useSettingsHydrationStore } from '@/stores/setting'
import type { SyncProvider } from '@/types/sync'

const delays = [
  ['disabled', 'disabled'], ['2', '2s'], ['3', '3s'], ['5', '5s'], ['10', '10s'],
  ['20', '20s'], ['30', '30s'], ['60', '1m'], ['120', '2m'],
] as const

export function GeneralSyncSettings({ locked, defaultOpen = false, provider }: {
  locked: boolean
  defaultOpen?: boolean
  provider: SyncProvider
}) {
  const managedFolder = provider === 'cloudFolder' || provider === 'iCloud'
  const ready = useSettingsHydrationStore(state => state.status === 'ready')
  const t = useTranslations('settings.sync')
  const {
    autoSync, setAutoSync, autoPullOnOpen, setAutoPullOnOpen,
    autoRecordSyncEnabled, setAutoRecordSyncEnabled,
    autoConversationSyncEnabled, setAutoConversationSyncEnabled,
    autoSettingsSyncEnabled, setAutoSettingsSyncEnabled,
    excludeSensitiveConfig, setExcludeSensitiveConfig,
  } = useSettingStore()

  async function changePrivacy(enabled: boolean) {
    if (!enabled && !await confirm(t('autoDataSyncPrivacyDisableConfirm'), {
      title: t('autoDataSyncPrivacyTitle'), kind: 'warning',
    })) return
    await setExcludeSensitiveConfig(enabled)
  }

  const categories = [
    { icon: Database, tone: 'bg-amber-500/10 text-amber-700 dark:text-amber-400', title: 'autoRecordSync', description: 'autoRecordSyncDesc', checked: autoRecordSyncEnabled, update: setAutoRecordSyncEnabled },
    { icon: MessageSquare, tone: 'bg-violet-500/10 text-violet-600 dark:text-violet-400', title: 'autoConversationSync', description: 'autoConversationSyncDesc', checked: autoConversationSyncEnabled, update: setAutoConversationSyncEnabled },
    { icon: Settings2, tone: 'bg-teal-500/10 text-teal-700 dark:text-teal-400', title: 'autoSettingsSync', description: 'autoSettingsSyncDesc', checked: autoSettingsSyncEnabled, update: setAutoSettingsSyncEnabled },
  ] as const

  return <Accordion type="single" collapsible defaultValue={defaultOpen ? 'general' : undefined}
    inert={locked || !ready} className="min-w-0 rounded-xl border bg-card px-3 sm:px-4">
    <AccordionItem value="general">
      <AccordionTrigger className="items-center justify-start gap-3 py-3.5 hover:no-underline">
        <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
          <SlidersHorizontal aria-hidden className="size-4" />
        </span>
        <span className="min-w-0 flex-1 space-y-1">
          <span className="block font-semibold">{t('generalSettings')}</span>
          <span className="block text-xs font-normal leading-relaxed text-muted-foreground">{t('generalSettingsHint')}</span>
          {!excludeSensitiveConfig && <span className="block text-xs text-warning-foreground">{t('privacyOff')}</span>}
        </span>
      </AccordionTrigger>
      <AccordionContent className="pb-1">
        <ItemGroup className="overflow-hidden border-t has-data-[size=sm]:gap-0 [&>*+*]:border-t-border [&>*]:rounded-none">
          <Item size="sm" className="mobile-setting-inline-item gap-3 px-0 py-3.5">
            <ItemMedia variant="icon" className="size-8 rounded-lg bg-sky-500/10 text-sky-700 dark:text-sky-400"><FileText /></ItemMedia>
            <ItemContent>
              <ItemTitle>{t('noteUpload')}</ItemTitle>
              <ItemDescription className="line-clamp-none">
                {t(managedFolder ? 'managedNoteSync' : autoSync === 'disabled' ? 'noteUploadOff' : 'autoSyncDesc')}
              </ItemDescription>
            </ItemContent>
            {!managedFolder && <ItemActions className="mobile-setting-inline-action">
              <ResponsiveSelect title={t('noteUpload')} value={autoSync} onValueChange={setAutoSync}
                className="min-w-20 sm:min-w-28"
                options={delays.map(([value, key]) => ({ value, label: t(`autoSyncOptions.${key}`) }))} />
            </ItemActions>}
          </Item>
          {categories.map(({ icon: Icon, tone, title, description, checked, update }) =>
            <Item key={title} size="sm" className="mobile-setting-inline-item gap-3 px-0 py-3.5">
              <ItemMedia variant="icon" className={cn('size-8 rounded-lg', tone)}><Icon /></ItemMedia>
              <ItemContent>
                <ItemTitle>{t(title)}</ItemTitle>
                <ItemDescription className="line-clamp-none">
                  {t(title === 'autoSettingsSync' && !excludeSensitiveConfig ? 'privacyWarning' : description)}
                </ItemDescription>
              </ItemContent>
              <ItemActions className="mobile-setting-inline-action">
                <Switch aria-label={t(title)} checked={checked} onCheckedChange={update} />
              </ItemActions>
            </Item>)}
        </ItemGroup>
        <Accordion type="single" collapsible className="border-t">
          <AccordionItem value="advanced">
            <AccordionTrigger className="items-center justify-start gap-3 py-3.5 hover:no-underline">
              <Settings2 aria-hidden className="mx-2 size-4 text-muted-foreground" />
              {t('advancedOptions')}
            </AccordionTrigger>
            <AccordionContent className="space-y-2">
              {!managedFolder && <Item variant="outline" size="sm" className="mobile-setting-inline-item">
                <ItemMedia variant="icon"><FileDown /></ItemMedia>
                <ItemContent>
                  <ItemTitle>{t('autoPullOnOpen')}</ItemTitle>
                  <ItemDescription>{t('autoPullOnOpenDesc')}</ItemDescription>
                </ItemContent>
                <ItemActions className="mobile-setting-inline-action">
                  <Switch aria-label={t('autoPullOnOpen')} checked={autoPullOnOpen}
                    onCheckedChange={setAutoPullOnOpen} />
                </ItemActions>
              </Item>}
              <Item variant={excludeSensitiveConfig ? 'muted' : 'warning'} size="sm" className="mobile-setting-inline-item">
                <ItemMedia variant="icon"><ShieldCheck /></ItemMedia>
                <ItemContent>
                  <ItemTitle>{t('autoDataSyncPrivacyTitle')}</ItemTitle>
                  <ItemDescription className="line-clamp-none">{t('autoDataSyncPrivacyDesc')}</ItemDescription>
                </ItemContent>
                <ItemActions className="mobile-setting-inline-action">
                  <Switch aria-label={t('autoDataSyncPrivacyTitle')} checked={excludeSensitiveConfig} onCheckedChange={changePrivacy} />
                </ItemActions>
              </Item>
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      </AccordionContent>
    </AccordionItem>
  </Accordion>
}
