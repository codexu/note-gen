import type { SyncDomain as AutoDataSyncDomain } from './sync-engine'

// Remote compatibility boundary. Old snapshots may have only a timestamp,
// or use lastUploadedDomains without per-domain version records.
export const AUTO_DATA_SYNC_DOMAINS: AutoDataSyncDomain[] = ['records', 'settings', 'conversations']

export interface AutoDataSyncRemoteMeta {
  updatedAtMs: number
  updatedAt: string | null
  deviceId: string | null
  provider: string | null
  domains: AutoDataSyncDomain[]
  lastUploadedDomains: AutoDataSyncDomain[]
  domainStates: Partial<Record<AutoDataSyncDomain, AutoDataSyncRemoteDomainState>>
  hasExplicitDomainStates: boolean
}

interface AutoDataSyncRemoteDomainState {
  updatedAtMs: number
  updatedAt: string | null
  deviceId: string | null
}

export function remoteDomainVersion(meta: AutoDataSyncRemoteMeta | null, domain: AutoDataSyncDomain) {
  if (!meta) return null
  return meta.domainStates[domain]?.updatedAtMs ?? (meta.hasExplicitDomainStates ? null : meta.updatedAtMs)
}

// A different domain may have committed while this operation was running.
// Only its own receipt (timestamp and originating device) must stay fixed.
export function assertDomainVersion(
  domain: AutoDataSyncDomain, observed: AutoDataSyncRemoteMeta | null, actual: AutoDataSyncRemoteMeta | null,
) {
  const expected = remoteDomainVersion(observed, domain)
  const current = remoteDomainVersion(actual, domain)
  const device = (meta: AutoDataSyncRemoteMeta | null) => meta?.domainStates[domain]?.deviceId ?? meta?.deviceId
  if (expected !== current || (expected !== null && device(observed) !== device(actual))) {
    throw new Error('SYNC_SWITCH_STALE')
  }
}

export function parseAutoDataSyncMeta(content: string | null): AutoDataSyncRemoteMeta | null {
  if (!content) {
    return null
  }

  try {
    const parsed: unknown = JSON.parse(content)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null
    }

    const data = parsed as Record<string, unknown>
    const parsedUpdatedAtMs = typeof data.updatedAtMs === 'number'
      ? data.updatedAtMs
      : typeof data.updatedAt === 'string'
        ? Date.parse(data.updatedAt)
        : 0

    if (!Number.isFinite(parsedUpdatedAtMs) || parsedUpdatedAtMs <= 0) {
      return null
    }

    const domains = normalizeAutoDataSyncDomains(data.domains)
    const lastUploadedDomains = normalizeAutoDataSyncDomains(data.lastUploadedDomains)
    const domainStates = normalizeAutoDataSyncDomainStates(
      data.domainStates,
      parsedUpdatedAtMs,
      typeof data.updatedAt === 'string' ? data.updatedAt : null,
      typeof data.deviceId === 'string' ? data.deviceId : null,
      lastUploadedDomains.length > 0 ? lastUploadedDomains : domains,
    )

    return {
      updatedAtMs: parsedUpdatedAtMs,
      updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : null,
      deviceId: typeof data.deviceId === 'string' ? data.deviceId : null,
      provider: typeof data.provider === 'string' ? data.provider : null,
      domains,
      lastUploadedDomains,
      domainStates,
      hasExplicitDomainStates: typeof data.domainStates === 'object'
        && data.domainStates !== null
        && !Array.isArray(data.domainStates),
    }
  } catch {
    return null
  }
}

function normalizeAutoDataSyncDomainStates(
  value: unknown,
  legacyUpdatedAtMs: number,
  legacyUpdatedAt: string | null,
  legacyDeviceId: string | null,
  legacyDomains: AutoDataSyncDomain[],
) {
  const result: AutoDataSyncRemoteMeta['domainStates'] = {}
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const entries = value as Record<string, unknown>
    for (const domain of AUTO_DATA_SYNC_DOMAINS) {
      const stateValue = entries[domain]
      if (typeof stateValue !== 'object' || stateValue === null || Array.isArray(stateValue)) continue
      const stateRecord = stateValue as Record<string, unknown>
      if (typeof stateRecord.updatedAtMs !== 'number' || !Number.isFinite(stateRecord.updatedAtMs)) continue
      result[domain] = {
        updatedAtMs: stateRecord.updatedAtMs,
        updatedAt: typeof stateRecord.updatedAt === 'string' ? stateRecord.updatedAt : null,
        deviceId: typeof stateRecord.deviceId === 'string' ? stateRecord.deviceId : null,
      }
    }
  }

  for (const domain of legacyDomains) {
    result[domain] ??= {
      updatedAtMs: legacyUpdatedAtMs,
      updatedAt: legacyUpdatedAt,
      deviceId: legacyDeviceId,
    }
  }
  return result
}

export function normalizeAutoDataSyncDomains(value: unknown): AutoDataSyncDomain[] {
  if (!Array.isArray(value)) {
    return []
  }

  return value.filter(isAutoDataSyncDomain)
}

function isAutoDataSyncDomain(value: unknown): value is AutoDataSyncDomain {
  return value === 'records' || value === 'settings' || value === 'conversations'
}
