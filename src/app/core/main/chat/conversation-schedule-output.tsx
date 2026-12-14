'use client'

import { useId, useMemo, useRef, useState } from 'react'
import { FileText, X } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { Button } from '@/components/ui/button'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import type { ScheduleDraft } from '@/lib/chat-schedule/plan'
import { previewSchedulePath, safeSchedulePath } from '@/lib/chat-schedule/output'
import useArticleStore from '@/stores/article'
import { flattenFileTree } from '../file/file-selection'
import { FileSelector } from './file-selector'

const fileNameTokens = ['{date}', '{title}', '{YYYY}', '{MM}', '{DD}', '{HH}', '{mm}']
const defaultName = '{date} {title}.md'

export function ScheduleOutput({ draft, title, nextAt, change }: {
  draft: ScheduleDraft
  title: string
  nextAt: number | null
  change: (patch: Partial<ScheduleDraft>) => void
}) {
  const t = useTranslations('record.chat.schedule')
  const id = useId()
  const name = useRef<HTMLInputElement>(null)
  const lastFolder = useRef(draft.folder ?? '')
  const [choosing, setChoosing] = useState(false)
  const enabled = draft.folder !== undefined
  const fileTree = useArticleStore(state => state.fileTree)
  const folders = useMemo(() => enabled ? flattenFileTree(fileTree)
    .filter(entry => entry.isDirectory && entry.isLocale && safeSchedulePath(entry.path))
    .map(entry => entry.path) : [], [enabled, fileTree])
  const path = previewSchedulePath(draft, title, nextAt ?? undefined)

  function insertToken(token: string) {
    const input = name.current
    if (!input) return
    const start = input.selectionStart ?? input.value.length
    const end = input.selectionEnd ?? start
    const position = start + token.length
    change({ fileName: input.value.slice(0, start) + token + input.value.slice(end) })
    requestAnimationFrame(() => {
      input.focus()
      input.setSelectionRange(position, position)
    })
  }

  return (
    <FieldGroup className="min-w-0 gap-3">
      <Field orientation="horizontal">
        <FieldLabel htmlFor={id + '-note'} className="min-h-7 cursor-pointer">{t('note')}</FieldLabel>
        <Switch id={id + '-note'} checked={enabled} onCheckedChange={checked => {
          if (!checked) lastFolder.current = draft.folder ?? ''
          change({ folder: checked ? lastFolder.current : undefined })
        }} />
      </Field>
      {enabled && (
        <>
          <div className="grid min-w-0 gap-3 @[24rem]:grid-cols-2">
            <Field className="min-w-0">
              <FieldLabel htmlFor={id + '-folder'} className="text-xs text-muted-foreground">{t('folder')}</FieldLabel>
              <Input
                id={id + '-folder'}
                list={id + '-folders'}
                className="pointer-coarse:h-11"
                value={draft.folder}
                placeholder={t('root')}
                autoComplete="off"
                onChange={event => change({ folder: event.target.value })}
              />
              <datalist id={id + '-folders'}>
                {folders.map(folder => <option key={folder} value={folder} />)}
              </datalist>
            </Field>
            <Field className="min-w-0">
              <FieldLabel htmlFor={id + '-name'} className="text-xs text-muted-foreground">{t('fileName')}</FieldLabel>
              <Input
                ref={name}
                id={id + '-name'}
                className="pointer-coarse:h-11"
                placeholder={defaultName}
                value={draft.fileName ?? ''}
                onChange={event => change({ fileName: event.target.value })}
              />
            </Field>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {fileNameTokens.map(token => (
              <Button
                key={token}
                type="button"
                size="xs"
                variant="secondary"
                className="font-mono text-xs font-normal pointer-coarse:h-9"
                aria-label={t('insertToken', { token })}
                onClick={() => insertToken(token)}
              >{token}</Button>
            ))}
          </div>
          <p className="min-w-0 text-xs wrap-anywhere text-muted-foreground">
            {path ? t('path', { path }) : <span className="text-destructive">{t('invalidPath')}</span>}
          </p>
          <div className="flex min-w-0 items-center gap-2">
            <Button type="button" variant="outline" className="min-w-0 flex-1 justify-start pointer-coarse:h-11" onClick={() => setChoosing(true)}>
              <FileText data-icon="inline-start" />
              <span className="truncate">{draft.templatePath || t('template')}</span>
            </Button>
            {draft.templatePath && (
              <Button variant="ghost" size="icon" type="button" aria-label={t('clearTemplate')} onClick={() => change({ templatePath: undefined })}>
                <X />
              </Button>
            )}
          </div>
          {draft.templatePath && <p className="text-xs text-muted-foreground">{t('templateHint')}</p>}
          {choosing && (
            <FileSelector isOpen onClose={() => setChoosing(false)} onFileSelect={file => change({ templatePath: file.relativePath })} />
          )}
        </>
      )}
    </FieldGroup>
  )
}
