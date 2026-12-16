'use client'

import { useState } from 'react'
import { useTranslations } from 'next-intl'
import { Sparkles } from 'lucide-react'
import { ItemGroup } from '@/components/ui/item'
import { Skeleton } from '@/components/ui/skeleton'
import { useSkillsStore } from '@/stores/skills'
import { CollectionEmpty, CollectionSearch, CollectionTabs } from '../../components/setting-collection'
import { SkillCard } from './skill-card'
import { SkillInstallActions } from './skill-install-actions'
import { RecommendedSkills } from './recommended-skills'

export function SkillsSettings({ showFileActions = true }: { showFileActions?: boolean }) {
  const t = useTranslations('settings.skills')
  const { globalSkills, projectSkills, initializing, refreshSkills } = useSkillsStore()
  const [tab, setTab] = useState('global')
  const [query, setQuery] = useState('')
  const global = tab === 'global'
  const skills = global ? globalSkills : projectSkills
  const keyword = query.trim().toLocaleLowerCase()
  const matches = skills.filter((skill) =>
    [skill.id, skill.name, skill.description, skill.author].some((text) =>
      text?.toLocaleLowerCase().includes(keyword),
    ),
  )

  return (
    <CollectionTabs
      label={t('title')}
      value={tab}
      onChange={(value) => {
        setTab(value)
        setQuery('')
      }}
      tabs={[
        { value: 'global', label: t('tabs.global'), count: globalSkills.length },
        { value: 'workspace', label: t('tabs.workspace'), count: projectSkills.length },
        { value: 'discover', label: t('tabs.discover') },
      ]}
    >
      {tab === 'discover' ? (
        <RecommendedSkills />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <CollectionSearch value={query} onChange={setQuery} placeholder={t('search')} />
            <SkillInstallActions
              scope={global ? 'global' : 'project'}
              showFileActions={showFileActions}
              onInstalled={async () => {
                await refreshSkills()
                setQuery('')
              }}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {t(global ? 'globalInstallHelp' : 'workspaceInstallHelp')}
          </p>
          {initializing && !skills.length ? (
            <div className="flex flex-col gap-2" aria-busy="true">
              <Skeleton className="h-20" />
              <Skeleton className="h-20" />
            </div>
          ) : matches.length ? (
            <ItemGroup className="gap-2">
              {matches.map((skill) => (
                <SkillCard key={skill.scope + '/' + skill.id} skill={skill} />
              ))}
            </ItemGroup>
          ) : keyword ? (
            <CollectionEmpty onClear={() => setQuery('')} />
          ) : (
            <CollectionEmpty
              icon={<Sparkles />}
              title={t(global ? 'noSkillsGlobal' : 'emptyWorkspace')}
              description={t(global ? 'noSkillsGlobalDesc' : 'emptyWorkspaceDesc')}
            />
          )}
        </>
      )}
    </CollectionTabs>
  )
}
