import { Store } from '@tauri-apps/plugin-store'

import type { AiConfig } from '@/app/core/setting/config'
import { fetchConfigCenterConfig } from '@/lib/config-center/client'
import type { ConfigCenterConfigKey } from '@/lib/config-center/types'
import {
  excludeBuiltInOpenAIProviders,
  isMainlandChinaAppStore,
} from '@/lib/ai/storefront-policy'

export const PROVIDER_TEMPLATE_CACHE_KEY = 'providerTemplatesCache'

// Keep the template key stable so older clients also match the renamed provider.
export function migrateWnapiProvider(config: AiConfig): AiConfig {
  if (config.templateSource === 'custom' || (config.templateKey || config.key) !== 'nftai') {
    return config
  }

  const oldEndpoint = config.baseURL === 'https://api.nftai.fun/v1' || config.baseURL === 'https://api.nftai.fun/v1/'
  const title = config.title.replace(/^NFTAI(?=( \(Copy\))*$)/, '涡牛API')
  if (!oldEndpoint && title === config.title && config.apiKeyUrl !== 'https://api.nftai.fun/register?aff=NOTE-GEN') {
    return config
  }

  return {
    ...config,
    title,
    baseURL: oldEndpoint ? 'https://api.wnapi.com/v1' : config.baseURL,
    apiKeyUrl: 'https://api.wnapi.com/register?aff=NOTE-GEN',
    icon: 'https://files.seeusercontent.com/2026/12/23/tOs6/pasted-image-1798023769189.webp',
  }
}

export interface ProviderTemplateCache {
  configKey?: ConfigCenterConfigKey
  versionCode?: number
  versionName?: string
  fetchedAt: string
  content: {
    providers: unknown[]
  }
}

function mapBuiltinTemplates(templates: AiConfig[]): AiConfig[] {
  return templates.map((template) => ({
    ...template,
    templateKey: template.templateKey || template.key,
    templateSource: 'builtin' as const,
  }))
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isValidUrl(value: unknown): value is string {
  if (!isNonEmptyString(value)) {
    return false
  }

  try {
    new URL(value)
    return true
  } catch {
    return false
  }
}

function parseContentPayload(payload: unknown) {
  if (!payload) {
    return null
  }

  if (typeof payload === 'string') {
    try {
      return JSON.parse(payload)
    } catch {
      return null
    }
  }

  if (typeof payload === 'object') {
    return payload
  }

  return null
}

function normalizeProviderTemplatesPayload(payload: unknown): AiConfig[] {
  const parsedPayload = parseContentPayload(payload)
  const providers = Array.isArray((parsedPayload as { providers?: unknown[] } | null)?.providers)
    ? (parsedPayload as { providers: unknown[] }).providers
    : []

  return providers
    .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object')
    .filter((item) => item.enabled !== false)
    .filter((item) => isNonEmptyString(item.key))
    .filter((item) => isNonEmptyString(item.title))
    .filter((item) => isValidUrl(item.baseURL))
    .map((item) => ({
      key: String(item.key).trim(),
      title: String(item.title).trim(),
      baseURL: String(item.baseURL).trim(),
      icon: isNonEmptyString(item.icon) ? item.icon.trim() : undefined,
      apiKeyUrl: isValidUrl(item.apiKeyUrl) ? item.apiKeyUrl.trim() : undefined,
      promotion: isNonEmptyString(item.promotion) ? item.promotion.trim() : undefined,
      sponsored: item.sponsored === true,
      enabled: true,
      templateSource: (item.templateSource as AiConfig['templateSource']) || 'remote',
    }))
}

function matchProviderTemplate({
  currentConfig,
  templates,
}: {
  currentConfig: AiConfig | undefined
  templates: AiConfig[]
}) {
  if (!currentConfig || templates.length === 0) {
    return null
  }

  if (isNonEmptyString(currentConfig.templateKey)) {
    const matchedByKey = templates.find((item) => item.key === currentConfig.templateKey)
    if (matchedByKey) {
      return matchedByKey
    }
  }

  if (isValidUrl(currentConfig.baseURL)) {
    const matchedByBaseUrl = templates.find((item) => item.baseURL === currentConfig.baseURL)
    if (matchedByBaseUrl) {
      return matchedByBaseUrl
    }
  }

  return null
}

function mapRemoteTemplates(content: ProviderTemplateCache['content'] | undefined): AiConfig[] {
  const templates = normalizeProviderTemplatesPayload(content).map(migrateWnapiProvider)

  return templates.map((template: AiConfig) => ({
    ...template,
    templateKey: template.key,
    templateSource: 'remote' as const,
  }))
}

function enforceStorefrontPolicy(
  templates: AiConfig[],
  configKey: ConfigCenterConfigKey,
): AiConfig[] {
  return configKey === 'providerTemplatesChina'
    ? excludeBuiltInOpenAIProviders(templates)
    : templates
}

export async function getCachedProviderTemplates(): Promise<AiConfig[]> {
  const configKey = await getProviderTemplateConfigKey()
  const store = await Store.load('store.json')
  const cached = await store.get<ProviderTemplateCache>(PROVIDER_TEMPLATE_CACHE_KEY)

  if (!cached || cached.configKey !== configKey || !cached.content?.providers?.length) {
    return []
  }

  return enforceStorefrontPolicy(mapRemoteTemplates(cached.content), configKey)
}

async function getProviderTemplateConfigKey(): Promise<ConfigCenterConfigKey> {
  return await isMainlandChinaAppStore()
    ? 'providerTemplatesChina'
    : 'providerTemplates'
}

async function fetchProviderTemplatesFromConfigCenter(
  configKey: ConfigCenterConfigKey,
  versionCode?: number | null,
): Promise<ProviderTemplateCache | null> {
  const result = await fetchConfigCenterConfig(configKey, versionCode)
  if (result.status === 'not-modified') {
    return null
  }

  const templates = enforceStorefrontPolicy(
    normalizeProviderTemplatesPayload(result.payload),
    configKey,
  )
  if (templates.length === 0) {
    throw new Error('Config center provider templates payload is empty')
  }

  return {
    configKey,
    versionCode: result.versionCode,
    versionName: result.versionName,
    fetchedAt: new Date().toISOString(),
    content: {
      providers: templates,
    },
  }
}

export async function loadProviderTemplates(builtinTemplates: AiConfig[]): Promise<AiConfig[]> {
  const configKey = await getProviderTemplateConfigKey()
  const store = await Store.load('store.json')
  const cached = await store.get<ProviderTemplateCache>(PROVIDER_TEMPLATE_CACHE_KEY)
  const matchingCache = cached?.configKey === configKey ? cached : undefined

  try {
    const latest = await fetchProviderTemplatesFromConfigCenter(configKey, matchingCache?.versionCode)
    if (latest) {
      await store.set(PROVIDER_TEMPLATE_CACHE_KEY, latest)
      await store.save()
      return enforceStorefrontPolicy(mapRemoteTemplates(latest.content), configKey)
    }

    if (matchingCache?.content?.providers?.length) {
      return enforceStorefrontPolicy(mapRemoteTemplates(matchingCache.content), configKey)
    }
  } catch (error) {
    console.error('[provider-templates] failed to fetch config center templates', error)
  }

  if (matchingCache?.content?.providers?.length) {
    return enforceStorefrontPolicy(mapRemoteTemplates(matchingCache.content), configKey)
  }

  return enforceStorefrontPolicy(mapBuiltinTemplates(builtinTemplates), configKey)
}

export function getProviderTemplateMatch(currentConfig: AiConfig | undefined, templates: AiConfig[]) {
  return matchProviderTemplate({
    currentConfig,
    templates,
  }) as AiConfig | null
}
