'use client'

import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { useEffect, useId, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { ChevronDown, Plus } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useWikiActionScope } from '@/components/wiki/use-wiki-action-scope'
import { useWikiErrorMessage } from '@/components/wiki/use-wiki-error-message'
import { getAllMarkdownFiles } from '@/lib/files'
import { getKnowledgeSettings } from '@/lib/knowledge-settings'
import { assertWikiContextCurrent, captureWikiWorkspaceGuard } from '@/lib/wiki/context'
import { isWikiFolderPath } from '@/lib/wiki/path'
import { addWikiScope } from '@/lib/wiki/settings'
import { getWikiSourceDocument, getWikiSourcePolicy } from '@/lib/wiki/sources'

const kinds = ['article-folder', 'article'] as const
type SourceKind = typeof kinds[number]
type Choice = { id: string; label: string }

/** Load choices for the active source kind only. */
export function WikiSourcePicker({ contextId, disabled }: { contextId: string; disabled: boolean }) {
  const t = useTranslations('wiki')
  const errorMessage = useWikiErrorMessage()
  const [open, setOpen] = useState(false)
  const [kind, setKind] = useState<SourceKind>('article-folder')
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(50)
  const [choices, setChoices] = useState<Choice[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const { busy, beginAction } = useWikiActionScope(`${contextId}:${kind}:${open}`)
  const kindId = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const content = useRef<HTMLDivElement>(null)

  if (useInputsChanged([open, kind, contextId, t, errorMessage]) && open) {
    setChoices(null)
    setError(null)
  }

  useEffect(() => {
    if (!open) return
    let active = true
    const workspace = captureWikiWorkspaceGuard()
    const load = async (): Promise<Choice[]> => {
      await assertWikiContextCurrent(contextId)
      const { enabledSourceTypes } = await getKnowledgeSettings()
      if (!enabledSourceTypes.includes('article')) return []
      const policy = await getWikiSourcePolicy(contextId)
      const files = (await getAllMarkdownFiles()).map(file => file.relativePath)
        .filter(path => !isWikiFolderPath(path) && policy.allowsArticle(path))
      if (kind === 'article') return files.sort().map(id => ({ id, label: id }))
      const folders = new Set<string>()
      for (const file of files) {
        const parts = file.split('/')
        for (let i = 1; i < parts.length; i++) folders.add(parts.slice(0, i).join('/'))
      }
      return [{ id: '', label: t('allArticles') }, ...[...folders].sort().map(id => ({ id, label: id }))]
    }
    void load().then(items => { if (active && workspace()) setChoices(items) })
      .catch(cause => { if (active && workspace()) setError(errorMessage(cause)) })
    return () => { active = false }
  }, [open, kind, contextId, t, errorMessage])

  async function choose(choice: Choice) {
    const action = beginAction()
    try {
      await assertWikiContextCurrent(contextId)
      if (!action.isCurrent()) return
      if (kind === 'article') {
        const document = await getWikiSourceDocument(`article:${choice.id}`)
        if (!document) throw new Error('WIKI_SOURCE_NOT_FOUND')
        if (document.derived) throw new Error('WIKI_GENERATED_SOURCE')
      }
      if (!action.isCurrent()) return
      await addWikiScope({ kind, ...choice }, contextId)
      if (action.isCurrent()) {
        if (content.current?.contains(document.activeElement)) trigger.current?.focus()
        setOpen(false)
      }
    } catch (cause) {
      if (action.isCurrent()) setError(errorMessage(cause))
    } finally { action.finish() }
  }

  const results = choices?.filter(choice => choice.label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  function changeOpen(value: boolean) {
    if (busy) return
    setQuery('')
    setLimit(50)
    if (value) {
      setChoices(null)
      setError(null)
    }
    setOpen(value)
  }

  return <Collapsible open={open} onOpenChange={changeOpen} className="contents">
    <CollapsibleTrigger asChild>
      <Button ref={trigger} variant="outline" size="sm" disabled={disabled} className="ms-auto">
        <Plus data-icon="inline-start" />{t('folder.selectSources')}
        <ChevronDown data-icon="inline-end" className="motion-safe:transition-transform group-aria-expanded/button:rotate-180" />
      </Button>
    </CollapsibleTrigger>
    <CollapsibleContent ref={content} className="min-w-0 basis-full">
      <div className="flex min-w-0 flex-col gap-2 rounded-lg border bg-muted/30 p-2">
        <div className="flex flex-wrap items-center gap-2">
          <Field orientation="horizontal" className="w-auto">
            <FieldLabel htmlFor={kindId} className="sr-only">{t('scopeKind')}</FieldLabel>
            <Select value={kind} disabled={busy || disabled} onValueChange={value => {
              setChoices(null)
              setError(null)
              setQuery('')
              setLimit(50)
              setKind(value as SourceKind)
            }}>
              <SelectTrigger id={kindId}><SelectValue /></SelectTrigger>
              <SelectContent><SelectGroup>{kinds.map(value => <SelectItem key={value} value={value}>{t(`scopeKinds.${value}`)}</SelectItem>)}</SelectGroup></SelectContent>
            </Select>
          </Field>
          <Input className="min-w-28 flex-1" aria-label={t('scopeSearch')} placeholder={t('scopeSearch')}
            value={query} onChange={event => { setQuery(event.target.value); setLimit(50) }} />
        </div>
        {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
        <div className="flex max-h-44 flex-col gap-1 overflow-y-auto">
          {results?.slice(0, limit).map(choice => <Button key={choice.id} variant="ghost" className="justify-start"
            disabled={busy || disabled} onClick={() => void choose(choice)}>
            <Plus data-icon="inline-start" /><span className="truncate" title={choice.label}>{choice.label}</span>
          </Button>)}
          {results && results.length > limit && <Button variant="outline" size="sm" onClick={() => setLimit(value => value + 50)}>{t('folder.showMore')}</Button>}
          {!error && !results?.length && <p role="status" className="px-2 py-3 text-sm text-muted-foreground">{results ? t('folder.noMatchingSources') : t('scopeLoading')}</p>}
        </div>
      </div>
    </CollapsibleContent>
  </Collapsible>
}
