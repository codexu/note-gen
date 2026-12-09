'use client'

import { useEffect, useState, type ReactNode } from 'react'
import { useTranslations } from 'next-intl'
import { ChevronDown } from 'lucide-react'
import { ModelSelect } from '@/app/core/setting/components/model-select'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { getWikiUsage } from '@/db/wiki'
import { getPluginLanguages } from '@/i18n/config'
import type { WikiSettings, WikiUsage } from '@/types/wiki'
import { useWikiErrorMessage } from './use-wiki-error-message'

function WikiUsageDetails({ contextId }: { contextId: string }) {
  const t = useTranslations('wiki')
  const errorMessage = useWikiErrorMessage()
  const [usage, setUsage] = useState<WikiUsage | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let awaitingInitial = true
    function onUsage(event: Event) {
      const detail = (event as CustomEvent<{ contextId: string; usage: WikiUsage }>).detail
      if (detail.contextId !== contextId) return
      awaitingInitial = false
      setUsage(detail.usage)
      setError(null)
    }
    window.addEventListener('wiki-usage-updated', onUsage)
    void getWikiUsage(contextId).then(total => {
      if (awaitingInitial) setUsage(total)
    }).catch(cause => {
      if (awaitingInitial) setError(errorMessage(cause))
    })
    return () => {
      awaitingInitial = false
      window.removeEventListener('wiki-usage-updated', onUsage)
    }
  }, [contextId, errorMessage])

  if (error) return <p role="alert" className="text-sm text-destructive">{error}</p>
  return <div className="grid gap-1">
    <dl className="grid grid-cols-2 gap-4">
      <div>
        <dt className="text-xs text-muted-foreground">{t('inputTokens')}</dt>
        <dd className="font-medium tabular-nums">{usage?.inputTokens.toLocaleString() ?? '…'}</dd>
      </div>
      <div>
        <dt className="text-xs text-muted-foreground">{t('outputTokens')}</dt>
        <dd className="font-medium tabular-nums">{usage?.outputTokens.toLocaleString() ?? '…'}</dd>
      </div>
    </dl>
    {usage && <p className="text-xs text-muted-foreground">{t(usage.estimated ? 'estimatedUsage' : 'actualUsage')}</p>}
  </div>
}

interface WikiAdvancedSettingsProps {
  settings: WikiSettings
  contextId: string
  busy: boolean
  onUpdate: (patch: Partial<WikiSettings>) => Promise<void>
  label: string
  children?: ReactNode
}

export function WikiAdvancedSettings({ settings, contextId, busy, onUpdate, label, children }: WikiAdvancedSettingsProps) {
  const t = useTranslations('wiki')
  const [open, setOpen] = useState(false)
  const languages = [...new Map([
    { value: 'zh', label: '中文' }, { value: 'en', label: 'English' }, ...getPluginLanguages(),
    { value: settings.language, label: settings.language },
  ].reverse().map(language => [language.value, language])).values()].reverse()

  return <Collapsible open={open} onOpenChange={setOpen} className="@container min-w-0 rounded-xl bg-muted/40 p-2">
    <CollapsibleTrigger asChild>
      <Button variant="ghost" size="sm" className="group h-auto min-h-8 w-full justify-between py-2">
        <span className="min-w-0 whitespace-normal text-left">{label}</span>
        <ChevronDown data-icon="inline-end" className="motion-safe:transition-transform group-data-[state=open]:rotate-180" />
      </Button>
    </CollapsibleTrigger>
    <CollapsibleContent className="flex flex-col gap-4 p-2 pt-3">
      <ItemGroup>
        <Item variant="outline">
          <ItemContent className="min-w-0">
            <ItemTitle>{t('model')}</ItemTitle>
            <ItemDescription>{t('modelDescription')}</ItemDescription>
          </ItemContent>
          <ItemActions inert={busy} className="w-full min-w-0 max-w-full @xl:w-auto [&>div]:max-w-full [&_[role=combobox]]:max-w-full">
            <ModelSelect
              modelKey="wiki" value={settings.modelId || ''} persistSelection={false} emptyLabel={t('inheritModel')}
              onValueChange={modelId => onUpdate({ modelId: modelId || null })}
            />
          </ItemActions>
        </Item>
        <Item variant="outline">
          <ItemContent className="min-w-0">
            <ItemTitle>{t('outputLanguage')}</ItemTitle>
            <ItemDescription>{t('outputLanguageDescription')}</ItemDescription>
          </ItemContent>
          <ItemActions className="max-w-full">
            <Select value={settings.language} disabled={busy} onValueChange={language => void onUpdate({ language })}>
              <SelectTrigger aria-label={t('outputLanguage')} className="max-w-full"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {languages.map(language => <SelectItem key={language.value} value={language.value}>{language.label}</SelectItem>)}
                </SelectGroup>
              </SelectContent>
            </Select>
          </ItemActions>
        </Item>
      </ItemGroup>
      {open && <WikiUsageDetails key={contextId} contextId={contextId} />}
      {children}
    </CollapsibleContent>
  </Collapsible>
}
