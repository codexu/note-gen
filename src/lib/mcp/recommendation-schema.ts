// Also imported directly by the config publishing workflow with Node's TypeScript support.
import {
  isNonEmptyString,
  isRecord,
  isSourceUrl,
  normalizeLocalizedText,
} from '../config-center/recommendation-fields.ts'
import type { MCPServerConfig } from './types'

export type MarketPackage = NonNullable<MCPServerConfig['marketPackage']>

export const marketCategories = ['writing', 'documents', 'research', 'web'] as const
export type MarketCategory = (typeof marketCategories)[number]

export interface RecommendedMcpServer {
  category?: MarketCategory
  offlineCapable?: boolean
  requiresApiKey?: boolean
  id: string
  name: string
  description: Record<string, string>
  sourceUrl: string
  package?: MarketPackage
  url?: string
  env?: Record<string, string>
}

export function marketPackage(value: unknown): MarketPackage | null {
  if (!isRecord(value)) return null
  const { registryType, identifier, version } = value
  if (registryType !== 'npm' && registryType !== 'pypi') return null
  const pattern = registryType === 'npm' ? /^(?:@[\w.-]+\/)?[\w][\w.-]*$/ : /^[a-z0-9][a-z0-9_.-]*$/i
  if (!isNonEmptyString(identifier) || !pattern.test(identifier) || !isNonEmptyString(version)) return null
  const pinned = /^\d+(?:\.\d+)+(?:-[\w.-]+)?$/.test(version)
  if (!pinned && !(registryType === 'pypi' && /^\d+(?:\.\d+)+(?:a|b|rc)\d+$/.test(version))) return null
  return { registryType, identifier, version }
}

export function normalizeMcpRecommendations(payload: unknown) {
  if (!isRecord(payload) || payload.schemaVersion !== 1 || !Array.isArray(payload.servers)) return null
  const servers: RecommendedMcpServer[] = []
  const ids = new Set<string>()
  const names = new Set<string>()
  for (const item of payload.servers) {
    if (
      !isRecord(item) ||
      !isNonEmptyString(item.id) ||
      item.id.length > 64 ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(item.id) ||
      ids.has(item.id) ||
      !isNonEmptyString(item.name) ||
      names.has(item.name.trim()) ||
      !isSourceUrl(item.sourceUrl)
    )
      return null
    const description = normalizeLocalizedText(item.description)
    if (
      !description ||
      Object.keys(item).some(
        (key) =>
          ![
            'offlineCapable',
            'requiresApiKey',
            'category',
            'id',
            'name',
            'description',
            'sourceUrl',
            'package',
            'url',
            'env',
          ].includes(key),
      )
    )
      return null
    const server: RecommendedMcpServer = {
      id: item.id,
      name: item.name.trim(),
      description,
      sourceUrl: item.sourceUrl.trim(),
    }
    for (const field of ['offlineCapable', 'requiresApiKey'] as const) {
      const value = item[field]
      if (value !== undefined) {
        if (typeof value !== 'boolean') return null
        server[field] = value
      }
    }
    if (item.category !== undefined) {
      const category = marketCategories.find((value) => value === item.category)
      if (!category) return null
      server.category = category
    }
    if (item.package !== undefined) {
      const pkg = marketPackage(item.package)
      if (
        !pkg ||
        item.url !== undefined ||
        !isRecord(item.package) ||
        Object.keys(item.package).some((key) => !['registryType', 'identifier', 'version'].includes(key))
      )
        return null
      server.package = pkg
      // Only allow known, package-specific launch options.
      if (item.env !== undefined) {
        if (!isRecord(item.env) || Object.keys(item.env).length !== 1) return null
        if (pkg.registryType === 'npm' && pkg.identifier === 'open-websearch' && item.env.MODE === 'stdio') {
          server.env = { MODE: 'stdio' }
        } else if (
          pkg.registryType === 'pypi' &&
          pkg.identifier === 'zotero-mcp' &&
          item.env.ZOTERO_LOCAL === 'true'
        ) {
          server.env = { ZOTERO_LOCAL: 'true' }
        } else return null
      }
    } else {
      if (!isSourceUrl(item.url) || /[{}]/.test(item.url) || item.env !== undefined) return null
      server.url = item.url.trim()
    }
    ids.add(server.id)
    names.add(server.name)
    servers.push(server)
  }
  return { schemaVersion: 1, servers }
}
