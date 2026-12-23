'use client'

import { useCallback, useState, type ReactNode } from 'react'
import { useTranslations } from 'next-intl'
import { CalendarRange, LayoutTemplate, Plus } from 'lucide-react'
import { ResponsiveSelect } from '@/components/responsive-select'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { ItemGroup } from '@/components/ui/item'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { toast } from '@/hooks/use-toast'
import { getTemplateRangeLabel, getTemplateRangeOptions } from '@/lib/template-range-utils'
import useSettingStore, { type GenTemplate, GenTemplateRange } from '@/stores/setting'
import { SettingType, useMobileSettingAdd } from '../components/setting-base'
import {
  CollectionEditMenu,
  CollectionEmpty,
  CollectionRow,
  CollectionSearch,
  CollectionSheet,
  CollectionTabs,
} from '../components/setting-collection'

export function SettingTemplate({ id, icon }: { id: string; icon?: ReactNode }) {
  const t = useTranslations()
  const label = useTranslations('settings.template')
  const templateList = useSettingStore((state) => state.templateList)
  const setTemplateList = useSettingStore((state) => state.setTemplateList)
  const [tab, setTab] = useState('all')
  const [query, setQuery] = useState('')
  const [draft, setDraft] = useState<GenTemplate | null>(null)
  const [saving, setSaving] = useState(false)
  const createTemplate = useCallback(() => {
    setDraft({ id: '', title: '', content: '', range: GenTemplateRange.All, status: tab !== 'disabled' })
  }, [tab])
  const addInHeader = useMobileSettingAdd(label('addTemplate'), createTemplate)
  const enabled = templateList.filter((item) => item.status !== false).length
  const keyword = query.trim().toLocaleLowerCase()
  const matches = templateList.filter(
    (item) =>
      (tab === 'all' || (tab === 'enabled') === (item.status !== false)) &&
      [item.title, item.content, getTemplateRangeLabel(item.range, t)].some((text) =>
        text.toLocaleLowerCase().includes(keyword),
      ),
  )

  async function save() {
    if (!draft || saving) return
    setSaving(true)
    const next = { ...draft, title: draft.title.trim() || label('customTemplate') }
    try {
      if (draft.id) {
        await setTemplateList(templateList.map((item) => (item.id === draft.id ? next : item)))
      } else {
        await setTemplateList([...templateList, { ...next, id: crypto.randomUUID() }])
        setQuery('')
        setTab('all')
      }
      setDraft(null)
    } catch (error) {
      toast({ description: String(error), variant: 'destructive' })
    } finally {
      setSaving(false)
    }
  }

  return (
    <SettingType id={id} icon={icon} title={label('title')} desc={label('desc')}>
      <CollectionTabs
        label={label('title')}
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'all', label: t('common.all'), count: templateList.length },
          { value: 'enabled', label: label('enabled'), count: enabled },
          { value: 'disabled', label: label('disabled'), count: templateList.length - enabled },
        ]}
      >
        <div className="flex flex-wrap items-center gap-2">
          <CollectionSearch value={query} onChange={setQuery} placeholder={label('search')} />
          {!addInHeader && (
            <Button onClick={createTemplate}>
              <Plus data-icon="inline-start" />
              {label('addTemplate')}
            </Button>
          )}
        </div>
        {matches.length ? (
          <ItemGroup className="gap-2">
            {matches.map((item) => (
              <CollectionRow
                key={item.id}
                icon={<LayoutTemplate />}
                title={item.title || label('customTemplate')}
                onOpen={() => setDraft(item)}
                description={item.content || label('noContent')}
                titleBadge={
                  <Badge variant="secondary">
                    <CalendarRange />
                    {getTemplateRangeLabel(item.range, t)}
                  </Badge>
                }
                actions={
                  <>
                    <Switch
                      checked={item.status !== false}
                      aria-label={label('toggle', { name: item.title })}
                      onCheckedChange={(status) =>
                        void setTemplateList(
                          templateList.map((entry) => (entry.id === item.id ? { ...entry, status } : entry)),
                        ).catch((error) => toast({ description: String(error), variant: 'destructive' }))
                      }
                    />
                    <CollectionEditMenu
                      title={item.title}
                      onEdit={() => setDraft(item)}
                      onDelete={
                        item.id === '0'
                          ? undefined
                          : () => setTemplateList(templateList.filter((entry) => entry.id !== item.id))
                      }
                    />
                  </>
                }
              />
            ))}
          </ItemGroup>
        ) : templateList.length ? (
          <CollectionEmpty
            onClear={() => {
              setTab('all')
              setQuery('')
            }}
          />
        ) : (
          <CollectionEmpty
            icon={<LayoutTemplate />}
            title={label('emptyTitle')}
            description={label('emptyDesc')}
          />
        )}
      </CollectionTabs>
      {draft && (
        <CollectionSheet
          open
          onClose={() => setDraft(null)}
          title={draft.id ? label('editTemplate') : label('addTemplate')}
          description={label('addTemplateDesc')}
          footer={
            <>
              <Button variant="outline" onClick={() => setDraft(null)}>
                {t('common.cancel')}
              </Button>
              <Button onClick={save} disabled={saving}>
                {saving && <Spinner data-icon="inline-start" />}
                {t('common.save')}
              </Button>
            </>
          }
        >
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="template-title">{label('name')}</FieldLabel>
              <Input
                id="template-title"
                value={draft.title}
                placeholder={label('customTemplate')}
                onChange={(e) => setDraft({ ...draft, title: e.target.value })}
              />
            </Field>
            <Field orientation="horizontal">
              <FieldLabel htmlFor="template-range">{label('scope')}</FieldLabel>
              <ResponsiveSelect
                id="template-range"
                className="w-fit max-w-full"
                title={label('scope')}
                value={draft.range ?? GenTemplateRange.All}
                onValueChange={(value) => setDraft({ ...draft, range: value as GenTemplateRange })}
                placeholder={label('selectScope')}
                options={getTemplateRangeOptions(t)}
              />
            </Field>
            <Field orientation="horizontal">
              <FieldLabel htmlFor="template-status">{label('useTemplate')}</FieldLabel>
              <Switch
                id="template-status"
                checked={draft.status !== false}
                onCheckedChange={(status) => setDraft({ ...draft, status })}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="template-content">{label('content')}</FieldLabel>
              <Textarea
                id="template-content"
                value={draft.content}
                className="min-h-48"
                maxRows={24}
                placeholder={label('content')}
                onChange={(e) => setDraft({ ...draft, content: e.target.value })}
              />
            </Field>
          </FieldGroup>
        </CollectionSheet>
      )}
    </SettingType>
  )
}
