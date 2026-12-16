'use client'

import { useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import { Ellipsis, FileText, Sparkles, Trash2 } from 'lucide-react'
import { ResponsiveActionMenu } from '@/components/responsive-action-menu'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { toast } from '@/hooks/use-toast'
import { isMobileDevice } from '@/lib/check'
import { skillManager } from '@/lib/skills'
import { inspectSkillPython, type SkillPythonStatus } from '@/lib/skills/runtime'
import type { SkillMetadata } from '@/lib/skills/types'
import { useSkillsStore } from '@/stores/skills'
import { CollectionRow, CollectionSheet } from '../../components/setting-collection'
import { SkillEnvironmentDialog } from './skill-environment-dialog'

export function SkillCard({ skill }: { skill: SkillMetadata }) {
  const t = useTranslations('settings.skills')
  const common = useTranslations('common')
  const labels = useTranslations('settings.collection')
  const { toggleSkill, deleteSkill } = useSkillsStore()
  const [details, setDetails] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [python, setPython] = useState<SkillPythonStatus | 'loading' | null>('loading')
  const [environmentVersion, setEnvironmentVersion] = useState(0)
  const content = skillManager.getSkill(skill.id, skill.scope)
  const inspectPython = !isMobileDevice() && content?.scripts.some((script) => script.type === 'python')
  const more = labels('more', { name: skill.name })

  useEffect(() => {
    if (!inspectPython) return
    let active = true
    void inspectSkillPython(skill.id, skill.scope)
      .then((status) => {
        if (active) setPython(status)
      })
      .catch(() => {
        if (active) setPython(null)
      })
    return () => {
      active = false
    }
  }, [inspectPython, skill.id, skill.scope, environmentVersion])

  async function change(action: 'toggle' | 'delete') {
    setBusy(true)
    try {
      if (action === 'toggle') await toggleSkill(skill.id)
      else await deleteSkill(skill.id, skill.scope)
    } catch (error) {
      toast({ description: String(error), variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }

  const runtime =
    inspectPython &&
    (python === 'loading' ? (
      <Spinner aria-label={t('pythonRuntime')} />
    ) : python?.available ? (
      <Badge variant="secondary">
        Python {python.version} · {python.managed ? t('isolatedRuntime') : t('systemRuntime')}
      </Badge>
    ) : (
      <Badge variant="destructive">Python · {t('runtimeUnavailable')}</Badge>
    ))

  return (
    <>
      <CollectionRow
        icon={<Sparkles />}
        title={skill.name}
        onOpen={() => setDetails(true)}
        description={skill.description}
        badges={runtime}
        actions={
          <>
            <Switch
              checked={skill.enabled !== false}
              disabled={busy}
              onCheckedChange={() => void change('toggle')}
              aria-label={t('enable') + ' ' + skill.name}
            />
            <ResponsiveActionMenu
              title={more}
              trigger={
                <Button variant="ghost" size="icon" aria-label={more} disabled={busy}>
                  <Ellipsis />
                </Button>
              }
              items={[
                { key: 'details', label: t('details'), icon: <FileText />, onSelect: () => setDetails(true) },
                {
                  key: 'delete',
                  label: t('deleteSkill'),
                  icon: <Trash2 />,
                  onSelect: () => setConfirming(true),
                  destructive: true,
                  separatorBefore: true,
                },
              ]}
            />
          </>
        }
      />
      <CollectionSheet
        open={details}
        onClose={() => setDetails(false)}
        title={skill.name}
        description={t(skill.scope === 'global' ? 'global' : 'project')}
      >
        {(skill.version || skill.author || runtime || !!content?.scripts.length) && (
          <div className="flex flex-wrap items-center gap-2">
            {skill.version && <Badge variant="outline">{skill.version}</Badge>}
            {skill.author && (
              <span className="break-all">{t('recommended.author', { author: skill.author })}</span>
            )}
            {runtime}
            {!!content?.scripts.length && (
              <SkillEnvironmentDialog
                skillId={skill.id}
                scope={skill.scope}
                onChanged={() => {
                  setPython('loading')
                  setEnvironmentVersion((value) => value + 1)
                }}
              />
            )}
          </div>
        )}
        {skill.description && <p className="whitespace-pre-wrap break-words">{skill.description}</p>}
        {content?.instructions && (
          <>
            <Separator />
            <h3 className="font-medium">{t('content')}</h3>
            <pre className="whitespace-pre-wrap break-words font-sans leading-relaxed">
              {content.instructions}
            </pre>
          </>
        )}
      </CollectionSheet>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="break-all">
              {t('deleteSkillTitle')} · {skill.name}
            </AlertDialogTitle>
            <AlertDialogDescription>{t('deleteSkillDesc')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{common('cancel')}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => void change('delete')}>
              {common('delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
