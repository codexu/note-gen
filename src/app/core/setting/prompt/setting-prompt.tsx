'use client'

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { useTranslations } from 'next-intl'
import { openUrl } from '@tauri-apps/plugin-opener'
import { ExternalLink, FileText, Plus, Sparkles } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { ItemGroup } from '@/components/ui/item'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { useI18n } from '@/hooks/useI18n'
import { toast } from '@/hooks/use-toast'
import { fetchAi } from '@/lib/ai/chat'
import usePromptStore, { type Prompt } from '@/stores/prompt'
import useSettingStore from '@/stores/setting'
import { SettingType, useMobileSettingAdd } from '../components/setting-base'
import {
  CollectionEditMenu,
  CollectionEmpty,
  CollectionRow,
  CollectionSearch,
  CollectionSheet,
  CollectionTabs,
} from '../components/setting-collection'

function PromptEditor({
  prompt,
  onClose,
  onCreated,
}: {
  prompt: Prompt
  onClose: () => void
  onCreated: () => void
}) {
  const t = useTranslations('settings.prompt')
  const common = useTranslations('common')
  const { currentLocale } = useI18n()
  const { addPrompt, updatePrompt } = usePromptStore()
  const [title, setTitle] = useState(prompt.title)
  const [content, setContent] = useState(prompt.content)
  const [optimizing, setOptimizing] = useState(false)
  const [saving, setSaving] = useState(false)

  async function optimize() {
    if (!content.trim() || optimizing) return
    setOptimizing(true)
    try {
      const optimized =
        await fetchAi(`Please optimize the following prompt in ${currentLocale}, making it clearer, more specific, and more effective.
Maintain its original meaning while improving expression, structure and logic. Return only the optimized prompt.

${content}`)
      if (!optimized) throw new Error()
      setContent(optimized)
      toast({ description: t('optimizeSuccess') })
    } catch {
      toast({ description: t('optimizeFailed'), variant: 'destructive' })
    } finally {
      setOptimizing(false)
    }
  }

  async function save() {
    if (!title.trim() || saving || optimizing) return
    setSaving(true)
    try {
      if (prompt.id) await updatePrompt({ ...prompt, title: title.trim(), content })
      else {
        await addPrompt({ title: title.trim(), content })
        onCreated()
      }
      onClose()
    } catch (error) {
      toast({ description: String(error), variant: 'destructive' })
    } finally {
      setSaving(false)
    }
  }

  return (
    <CollectionSheet
      open
      onClose={onClose}
      title={prompt.id ? t('editPrompt') : t('addPrompt')}
      description={t('addPromptDesc')}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            {common('cancel')}
          </Button>
          <Button onClick={save} disabled={!title.trim() || saving || optimizing}>
            {saving && <Spinner data-icon="inline-start" />}
            {common('save')}
          </Button>
        </>
      }
    >
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="prompt-title">{t('promptTitle')}</FieldLabel>
          <Input
            id="prompt-title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t('promptTitlePlaceholder')}
          />
        </Field>
        <Field>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <FieldLabel htmlFor="prompt-content">{t('promptContent')}</FieldLabel>
            <Button
              variant="outline"
              size="sm"
              onClick={optimize}
              disabled={!content.trim() || saving || optimizing}
            >
              {optimizing ? <Spinner data-icon="inline-start" /> : <Sparkles data-icon="inline-start" />}
              {optimizing ? t('optimizing') : t('optimizePrompt')}
            </Button>
          </div>
          <Textarea
            id="prompt-content"
            className="min-h-48"
            maxRows={24}
            value={content}
            readOnly={optimizing}
            onChange={(e) => setContent(e.target.value)}
            placeholder={t('promptContentPlaceholder')}
          />
        </Field>
      </FieldGroup>
    </CollectionSheet>
  )
}

export function SettingPrompt({ id, icon }: { id: string; icon?: ReactNode }) {
  const t = useTranslations('settings.prompt')
  const common = useTranslations('common')
  const { promptList, initPromptData, deletePrompt, currentPrompt } = usePromptStore()
  const systemPrompt = useSettingStore((state) => state.systemPrompt)
  const setSystemPrompt = useSettingStore((state) => state.setSystemPrompt)
  const [tab, setTab] = useState('prompts')
  const [query, setQuery] = useState('')
  const [editing, setEditing] = useState<Prompt | null>(null)
  const [draft, setDraft] = useState<string | null>(null)
  const createPrompt = useCallback(() => setEditing({ id: '', title: '', content: '' }), [])
  const addInHeader = useMobileSettingAdd(t('addPrompt'), createPrompt, tab === 'prompts')
  const guidance = draft ?? systemPrompt
  const keyword = query.trim().toLocaleLowerCase()
  const matches = promptList.filter((item) =>
    [item.title, item.content].some((text) => text.toLocaleLowerCase().includes(keyword)),
  )

  useEffect(() => {
    void initPromptData()
  }, [initPromptData])

  async function saveGuidance() {
    try {
      await setSystemPrompt(guidance)
      setDraft(null)
      toast({ description: t('systemPrompt.saveSuccess') })
    } catch (error) {
      toast({ description: String(error), variant: 'destructive' })
    }
  }

  return (
    <SettingType id={id} title={t('title')} desc={t('desc')} icon={icon}>
      <CollectionTabs
        label={t('title')}
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'prompts', label: t('mine'), count: promptList.length },
          { value: 'guidance', label: t('systemPrompt.title') },
        ]}
        actions={
          tab === 'prompts' && (
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                void openUrl('https://github.com/topics/prompt-engineering').catch((error) =>
                  toast({ description: String(error), variant: 'destructive' }),
                )
              }
            >
              <ExternalLink data-icon="inline-start" />
              {t('promptLibrary')}
            </Button>
          )
        }
      >
        {tab === 'prompts' ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <CollectionSearch value={query} onChange={setQuery} placeholder={t('search')} />
              {!addInHeader && (
                <Button onClick={createPrompt}>
                  <Plus data-icon="inline-start" />
                  {t('addPrompt')}
                </Button>
              )}
            </div>
            {matches.length ? (
              <ItemGroup className="gap-2">
                {matches.map((prompt) => (
                  <CollectionRow
                    key={prompt.id}
                    icon={<FileText />}
                    title={prompt.title}
                    description={prompt.content || t('noContent')}
                    onOpen={() => setEditing(prompt)}
                    titleBadge={
                      currentPrompt?.id === prompt.id && <Badge variant="secondary">{t('current')}</Badge>
                    }
                    actions={
                      <CollectionEditMenu
                        title={prompt.title}
                        onEdit={() => setEditing(prompt)}
                        onDelete={prompt.isDefault ? undefined : () => deletePrompt(prompt.id)}
                      />
                    }
                  />
                ))}
              </ItemGroup>
            ) : keyword ? (
              <CollectionEmpty onClear={() => setQuery('')} />
            ) : (
              <CollectionEmpty icon={<FileText />} title={t('empty')} />
            )}
          </>
        ) : (
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="system-prompt">{t('systemPrompt.label')}</FieldLabel>
              <FieldDescription>{t('systemPrompt.help')}</FieldDescription>
              <Textarea
                id="system-prompt"
                className="min-h-56"
                maxRows={30}
                value={guidance}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={t('systemPrompt.placeholder')}
              />
            </Field>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="ghost" onClick={() => setDraft('')} disabled={!guidance}>
                {t('systemPrompt.reset')}
              </Button>
              <Button
                className="ml-auto"
                variant="outline"
                onClick={() => setDraft(null)}
                disabled={guidance === systemPrompt}
              >
                {common('cancel')}
              </Button>
              <Button onClick={saveGuidance} disabled={guidance === systemPrompt}>
                {common('save')}
              </Button>
            </div>
          </FieldGroup>
        )}
      </CollectionTabs>
      {editing && (
        <PromptEditor prompt={editing} onClose={() => setEditing(null)} onCreated={() => setQuery('')} />
      )}
    </SettingType>
  )
}
