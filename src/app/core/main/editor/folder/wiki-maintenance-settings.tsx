'use client'

import { useId, useState } from 'react'
import { useTranslations } from 'next-intl'
import { ArrowUpRight, X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldContent, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Switch } from '@/components/ui/switch'
import type { useWikiData } from '@/components/wiki/use-wiki-data'
import { removeWikiScope, updateWikiSettings } from '@/lib/wiki/settings'
import { useSettingsDialogStore } from '@/stores/settings-dialog'
import { isWikiNoteScope } from '@/types/wiki'
import { WikiSourcePicker } from './wiki-source-picker'

interface WikiMaintenanceSettingsProps {
  data: NonNullable<ReturnType<typeof useWikiData>['data']>
  busy: boolean
  run: (action: () => Promise<void>) => Promise<void>
}

export function WikiMaintenanceSettings({ data, busy, run }: WikiMaintenanceSettingsProps) {
  const t = useTranslations('wiki')
  const { settings, context } = data
  const switchId = useId()
  const [scopeLimit, setScopeLimit] = useState(6)
  const selected = settings.scopes.filter(scope => scope.enabled && scope.effect !== 'exclude' && isWikiNoteScope(scope))

  return <div className="flex min-w-0 flex-col gap-4">
    <Field orientation="horizontal">
      <FieldContent>
        <div className="flex flex-wrap items-center gap-x-2">
          <FieldLabel htmlFor={switchId}>{t('folder.maintenanceTitle')}</FieldLabel>
          <Button type="button" variant="ghost" size="xs" className="text-muted-foreground"
            onClick={() => useSettingsDialogStore.getState().openSettings('rag')}>
            {t('folder.settings')}<ArrowUpRight data-icon="inline-end" />
          </Button>
        </div>
        <FieldDescription id={`${switchId}-description`}>{t('folder.maintenanceDescription')}</FieldDescription>
      </FieldContent>
      <Switch id={switchId} aria-describedby={`${switchId}-description`} checked={settings.enabled} disabled={busy}
        onCheckedChange={enabled => void run(() => updateWikiSettings({ enabled }, context.id))} />
    </Field>
    {settings.enabled && (
      <section className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5 border-t pt-3">
        <h3 className="shrink-0 text-sm font-medium">{t('scopeTitle')}</h3>
        {selected.length ? <>
          {selected.slice(0, scopeLimit).map(scope => {
            const label = scope.label || scope.id || t('allArticles')
            return <Badge key={scope.key} variant="secondary" className="max-w-full gap-1">
              <span className="min-w-0 truncate" title={label}>{label}</span>
              <button type="button" className="shrink-0 rounded-sm focus-visible:outline-ring" disabled={busy}
                aria-label={`${t('removeScope')} · ${label}`} onClick={() => void run(() => removeWikiScope(scope.key, context.id))}>
                <X className="size-3" aria-hidden="true" />
              </button>
            </Badge>
          })}
          {selected.length > scopeLimit && <Button variant="link" size="xs" onClick={() => setScopeLimit(limit => limit + 20)}>
            {t('folder.showMore')}
          </Button>}
        </> : <p className="text-sm text-muted-foreground">{t('scopeEmptyDescription')}</p>}
        <WikiSourcePicker contextId={context.id} disabled={busy} />
      </section>
    )}
  </div>
}
