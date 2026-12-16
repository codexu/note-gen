'use client'

import { useEffect, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { Brain, CheckCheck, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ItemGroup } from '@/components/ui/item'
import { Label } from '@/components/ui/label'
import { ResponsiveSelect } from '@/components/responsive-select'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { useMobileSettingAction } from '@/app/core/setting/components/setting-base'
import {
  CollectionEmpty,
  CollectionSearch,
  CollectionSheet,
  CollectionTabs,
} from '@/app/core/setting/components/setting-collection'
import { useIsMobileApp } from '@/hooks/use-mobile'
import type { MemoryStatus } from '@/db/memories'
import useMemoriesStore from '@/stores/memories'
import { MemoryForm } from './memory-form'
import { MemoryItem } from './memory-item'

const statuses = ['active', 'pending', 'archived'] as const
const kinds = ['preference', 'fact', 'experience', 'decision'] as const
const scopes = ['global', 'workspace'] as const

export function MemoryList() {
  const t = useTranslations('settings.memories')
  const { memories, loading, policy, loadMemories, loadPolicy, updatePolicy, approveMemory } =
    useMemoriesStore()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState('all')
  const [scope, setScope] = useState('all')
  const [status, setStatus] = useState<MemoryStatus>('active')
  const [approving, setApproving] = useState(false)
  const mobile = useIsMobileApp()
  const mobileAddAction = useMemo(
    () => ({
      label: t('addMemory'),
      icon: <Plus />,
      onClick: () => setOpen(true),
    }),
    [t],
  )
  useMobileSettingAction(mobileAddAction)

  useEffect(() => {
    void Promise.all([loadMemories(), loadPolicy()])
  }, [loadMemories, loadPolicy])

  const counts = useMemo(() => {
    const result = { active: 0, pending: 0, archived: 0 }
    for (const memory of memories) result[memory.status]++
    return result
  }, [memories])
  const keyword = query.trim().toLocaleLowerCase()
  const filtered = useMemo(
    () =>
      memories.filter(
        (memory) =>
          memory.status === status &&
          (kind === 'all' || memory.kind === kind) &&
          (scope === 'all' || memory.scopeType === scope) &&
          (!keyword || memory.content.toLocaleLowerCase().includes(keyword)),
      ),
    [memories, status, kind, scope, keyword],
  )
  const hasFilters = Boolean(keyword) || kind !== 'all' || scope !== 'all'

  function clearFilters() {
    setQuery('')
    setKind('all')
    setScope('all')
  }

  const summary =
    hasFilters || status === 'archived'
      ? t('found', { count: filtered.length })
      : t('summary', { count: counts.active + counts.pending })

  async function approveAll() {
    setApproving(true)
    try {
      await Promise.all(filtered.map((memory) => approveMemory(memory.id)))
      toast.success(t('approvedAll', { count: filtered.length }))
    } catch (error) {
      toast.error(t('errorSave'), { description: String(error) })
    } finally {
      setApproving(false)
    }
  }

  return (
    <>
      <CollectionTabs
        label={t('title')}
        value={status}
        onChange={(value) => setStatus(value as MemoryStatus)}
        tabs={statuses.map((value) => ({ value, label: t(`statuses.${value}`), count: counts[value] }))}
        actions={
          <Label title={t('policy.generateDescription')}>
            {t('policy.generate')}
            <Switch
              aria-label={t('policy.generate')}
              disabled={!policy}
              checked={policy?.generateMemories ?? true}
              onCheckedChange={(checked) => void updatePolicy({ generateMemories: checked })}
            />
          </Label>
        }
      >
        <div className="flex flex-wrap items-center gap-2">
          <CollectionSearch value={query} onChange={setQuery} placeholder={t('filters.search')} />
          <div className="flex flex-wrap items-center gap-2">
            <ResponsiveSelect
              className="w-fit"
              title={t('filters.allKinds')}
              value={kind}
              onValueChange={setKind}
              options={[
                { value: 'all', label: t('filters.allKinds') },
                ...kinds.map((value) => ({ value, label: t(`kinds.${value}`) })),
              ]}
            />
            <ResponsiveSelect
              className="w-fit"
              title={t('filters.allScopes')}
              value={scope}
              onValueChange={setScope}
              options={[
                { value: 'all', label: t('filters.allScopes') },
                ...scopes.map((value) => ({ value, label: t(`scopes.${value}`) })),
              ]}
            />
          </div>
          {!mobile && (
            <Button className="ml-auto" onClick={() => setOpen(true)}>
              <Plus data-icon="inline-start" />
              {t('addMemory')}
            </Button>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground" aria-live="polite">
            {summary}
          </p>
          {status === 'pending' && filtered.length > 0 && (
            <Button variant="outline" size="sm" disabled={approving || loading} onClick={approveAll}>
              {approving ? <Spinner data-icon="inline-start" /> : <CheckCheck data-icon="inline-start" />}
              {hasFilters ? t('approveMatches', { count: filtered.length }) : t('actions.approveAll')}
            </Button>
          )}
        </div>
        {loading ? (
          <div className="flex flex-col gap-2" aria-busy="true">
            <Skeleton className="h-20" />
            <Skeleton className="h-20" />
          </div>
        ) : filtered.length ? (
          <ItemGroup className="gap-2">
            {filtered.map((memory) => (
              <MemoryItem key={memory.id} memory={memory} />
            ))}
          </ItemGroup>
        ) : hasFilters ? (
          <CollectionEmpty title={t('noMatches')} description={t('noMatchesHint')} onClear={clearFilters} />
        ) : (
          <CollectionEmpty
            icon={<Brain />}
            title={status === 'active' ? t('empty') : t(`emptyStatus.${status}`)}
            description={status === 'active' ? t('emptyHint') : undefined}
          />
        )}
      </CollectionTabs>
      <CollectionSheet
        open={open}
        onClose={() => setOpen(false)}
        title={t('form.title')}
        description={t('form.description')}
      >
        <MemoryForm
          onSuccess={(next) => {
            clearFilters()
            setStatus(next)
            setOpen(false)
          }}
        />
      </CollectionSheet>
    </>
  )
}
