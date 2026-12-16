import builtinRecommendations from '../../../config/recommended-skills.json'
import { createRecommendationLoader } from '@/lib/config-center/recommendations'
import {
  isRecord,
  isNonEmptyString,
  isSourceUrl,
  normalizeLocalizedText,
} from '@/lib/config-center/recommendation-fields'

export { getRecommendationText as getRecommendedSkillText } from '@/lib/config-center/recommendation-fields'

export const skillCategories = ['writing', 'documents', 'communication', 'other'] as const
export type SkillCategory = (typeof skillCategories)[number]

// Cached and previously published recommendations may predate categories.
const builtinCategories = new Map(
  builtinRecommendations.skills.map((skill) => [skill.id, skill.category] as const),
)

export interface RecommendedSkill {
  category: SkillCategory
  id: string
  name: Record<string, string>
  description: Record<string, string>
  author: string
  sourceUrl: string
}

interface RecommendedSkillsConfig {
  schemaVersion: 1
  skills: RecommendedSkill[]
}

function normalizeConfig(payload: unknown): RecommendedSkillsConfig | null {
  if (!isRecord(payload) || payload.schemaVersion !== 1 || !Array.isArray(payload.skills)) return null

  const skills: RecommendedSkill[] = []
  const ids = new Set<string>()
  for (const item of payload.skills) {
    if (
      !isRecord(item) ||
      !isNonEmptyString(item.id) ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(item.id) ||
      item.id.length > 64 ||
      ids.has(item.id) ||
      !isNonEmptyString(item.author) ||
      !isSourceUrl(item.sourceUrl)
    ) {
      return null
    }

    const name = normalizeLocalizedText(item.name)
    const description = normalizeLocalizedText(item.description)
    if (!name || !description) return null

    const category = item.category ?? builtinCategories.get(item.id)
    ids.add(item.id)
    skills.push({
      id: item.id,
      category: skillCategories.find((key) => key === category) ?? 'other',
      name,
      description,
      author: item.author.trim(),
      sourceUrl: item.sourceUrl.trim(),
    })
  }

  // An empty list is valid: publishing one removes all recommendations.
  return { schemaVersion: 1, skills }
}

export const loadRecommendedSkills = createRecommendationLoader(
  'recommendedSkills',
  builtinRecommendations,
  normalizeConfig,
  (config) => config.skills,
)
