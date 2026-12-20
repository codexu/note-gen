'use client'

import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { useEffect, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { openUrl } from '@tauri-apps/plugin-opener'
import { FileText, MessagesSquare, PenLine, RefreshCw, Sparkles } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { useToast } from '@/hooks/use-toast'
import {
  getRecommendedSkillText,
  loadRecommendedSkills,
  skillCategories,
  type RecommendedSkill,
} from '@/lib/skills/recommendations'
import { useSkillsStore } from '@/stores/skills'
import { MarketplaceCard, MarketplaceFilters, MarketplaceGrid } from '../../components/marketplace'
import { CollectionEmpty, CollectionSearch } from '../../components/setting-collection'
import { RecommendedSkillInstallDialog } from './recommended-skill-install-dialog'

const categoryIcons = {
  writing: PenLine,
  documents: FileText,
  communication: MessagesSquare,
  other: Sparkles,
}

export function RecommendedSkills() {
  const t = useTranslations('settings.skills.recommended')
  const locale = useLocale()
  const { toast } = useToast()
  const globalSkills = useSkillsStore((state) => state.globalSkills)
  const projectSkills = useSkillsStore((state) => state.projectSkills)
  const [skills, setSkills] = useState<RecommendedSkill[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('all')
  const [uninstalledOnly, setUninstalledOnly] = useState(false)
  const [refreshKey, setRefreshKey] = useState(0)
  const [selected, setSelected] = useState<RecommendedSkill | null>(null)
  const installedIds = new Set([...globalSkills, ...projectSkills].map((skill) => skill.id))

  if (useInputsChanged([refreshKey])) {
    setLoading(true)
    setError(null)
  }

  useEffect(() => {
    let active = true
    void loadRecommendedSkills()
      .then((result) => {
        if (!active) return
        setSkills(result)
        setCategory((current) => (result.some((skill) => skill.category === current) ? current : 'all'))
      })
      .catch((reason) => {
        if (active) setError(reason instanceof Error ? reason.message : String(reason))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [refreshKey])

  async function openSource(sourceUrl: string) {
    try {
      await openUrl(sourceUrl)
    } catch (reason) {
      toast({ title: t('source'), description: String(reason), variant: 'destructive' })
    }
  }

  function resetFilters() {
    setQuery('')
    setCategory('all')
    setUninstalledOnly(false)
  }

  const categories = skillCategories
    .filter((value) => skills.some((skill) => skill.category === value))
    .map((value) => ({ value, label: t(`categories.${value}`) }))
  const keyword = query.trim().toLocaleLowerCase()
  const matches = skills.filter((skill) => {
    if (uninstalledOnly && installedIds.has(skill.id)) return false
    if (category !== 'all' && skill.category !== category) return false
    return (
      !keyword ||
      [
        skill.id,
        skill.author,
        t(`categories.${skill.category}`),
        ...Object.values(skill.name),
        ...Object.values(skill.description),
      ].some((text) => text.toLocaleLowerCase().includes(keyword))
    )
  })

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <CollectionSearch value={query} onChange={setQuery} placeholder={t('search')} />
        <Button
          variant="outline"
          size="icon"
          aria-label={t('refresh')}
          title={t('refresh')}
          disabled={loading}
          onClick={() => setRefreshKey((value) => value + 1)}
        >
          {loading ? <Spinner /> : <RefreshCw />}
        </Button>
      </div>
      <MarketplaceFilters
        label={t('featured')}
        total={skills.length}
        categories={categories}
        category={category}
        onCategoryChange={setCategory}
        filterLabel={t('uninstalledOnly')}
        checked={uninstalledOnly}
        onCheckedChange={setUninstalledOnly}
      />
      <p className="text-xs text-muted-foreground">{t('description')}</p>
      {error && (
        <Alert variant="destructive">
          <AlertTitle>{t('loadError')}</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <MarketplaceGrid loading={loading} showSkeletons={!skills.length}>
        {matches.map((skill) => {
          const installed = installedIds.has(skill.id)
          return (
            <MarketplaceCard
              key={skill.id}
              icon={categoryIcons[skill.category]}
              name={getRecommendedSkillText(skill.name, locale)}
              description={getRecommendedSkillText(skill.description, locale)}
              installed={installed}
              installLabel={installed ? t('installed') : t('install')}
              onInstall={() => setSelected(skill)}
              sourceLabel={t('source')}
              onSource={() => void openSource(skill.sourceUrl)}
            >
              <Badge variant="secondary">{t(`categories.${skill.category}`)}</Badge>
              <span className="min-w-0 truncate text-xs text-muted-foreground" title={skill.author}>
                {t('author', { author: skill.author })}
              </span>
            </MarketplaceCard>
          )
        })}
      </MarketplaceGrid>
      {!loading &&
        !error &&
        matches.length === 0 &&
        (skills.length ? (
          <CollectionEmpty onClear={resetFilters} />
        ) : (
          <CollectionEmpty icon={<Sparkles />} title={t('empty')} />
        ))}
      {selected && <RecommendedSkillInstallDialog skill={selected} onClose={() => setSelected(null)} />}
    </>
  )
}
