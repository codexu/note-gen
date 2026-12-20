'use client'

import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { useEffect, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { openUrl } from '@tauri-apps/plugin-opener'
import { fetch } from '@tauri-apps/plugin-http'
import { BookOpen, FileText, Globe, PenLine, Package, RefreshCw, Search } from 'lucide-react'
import { Spinner } from '@/components/ui/spinner'
import { getRecommendationText, isSourceUrl } from '@/lib/config-center/recommendation-fields'
import { loadRecommendedMcpServers } from '@/lib/mcp/recommendations'
import {
  marketCategories,
  type MarketCategory,
  marketPackage,
  type MarketPackage,
  type RecommendedMcpServer,
} from '@/lib/mcp/recommendation-schema'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { MarketplaceCard, MarketplaceFilters, MarketplaceGrid } from '../components/marketplace'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Empty, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Item, ItemGroup, ItemActions, ItemContent, ItemTitle } from '@/components/ui/item'
import { RuntimeSheet } from './runtime-environment-card'
import { useMcpStore } from '@/stores/mcp'
import { inspectMcpRuntime } from '@/lib/mcp/runtime-assistant'
import { mcpServerManager } from '@/lib/mcp/server-manager'
import { sanitizeMcpError } from '@/lib/mcp/diagnostics'
import { useToast } from '@/hooks/use-toast'
import type { MCPServerConfig } from '@/lib/mcp/types'

const categoryIcons = { writing: PenLine, documents: FileText, research: BookOpen, web: Globe }

type Listing = {
  category?: MarketCategory
  offlineCapable?: boolean
  requiresApiKey?: boolean
  marketId?: string
  updateId?: string
  name: string
  description: string
  pkg?: MarketPackage
  url?: string
  source?: string
  env?: Record<string, string>
}
type RegistryServer = {
  name: string
  description: string
  repository?: { url: string }
  remotes?: { type: string; url: string }[]
  packages?: (MarketPackage & {
    transport?: { type: string }
    packageArguments?: unknown[]
    runtimeArguments?: unknown[]
  })[]
}

function listing(server: RegistryServer): Listing[] {
  if (!server.name || typeof server.name !== 'string') return []
  const source = server.repository?.url
  const base = {
    name: server.name,
    description: server.description,
    source: isSourceUrl(source) ? source : undefined,
  }
  const remote = server.remotes?.find(
    (r) => r.type === 'streamable-http' && isSourceUrl(r.url) && !/[{}]/.test(r.url),
  )
  if (remote) return [{ ...base, url: remote.url }]
  const pkg = server.packages
    ?.filter(
      (p) => p.transport?.type === 'stdio' && !p.packageArguments?.length && !p.runtimeArguments?.length,
    )
    .map(marketPackage)
    .find(Boolean)
  return pkg ? [{ ...base, pkg }] : []
}

function launch(entry: Listing): Pick<MCPServerConfig, 'type' | 'command' | 'args' | 'url' | 'env'> {
  const p = entry.pkg
  if (!p) return { type: 'http', url: entry.url }
  return p.registryType === 'npm'
    ? { type: 'stdio', command: 'npx', args: ['-y', p.identifier + '@' + p.version], env: entry.env }
    : { type: 'stdio', command: 'uvx', args: [p.identifier + '==' + p.version], env: entry.env }
}

export function Marketplace() {
  const t = useTranslations('settings.mcp')
  const { toast } = useToast()
  const store = useMcpStore()
  const [offlineOnly, setOfflineOnly] = useState(false)
  const [category, setCategory] = useState('all')
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Listing[] | null>(null)
  const [pending, setPending] = useState<Listing>()
  const [busy, setBusy] = useState(false)
  const [missing, setMissing] = useState('')
  const [updates, setUpdates] = useState<Record<string, string>>({})
  const locale = useLocale()
  const [featured, setFeatured] = useState<RecommendedMcpServer[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshKey, setRefreshKey] = useState(0)

  if (useInputsChanged([refreshKey])) {
    setLoading(true)
  }

  useEffect(() => {
    let active = true
    void loadRecommendedMcpServers()
      .then((servers) => {
        if (active) setFeatured(servers)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [refreshKey])

  const curated: Listing[] = featured.map((server) => ({
    category: server.category,
    offlineCapable: server.offlineCapable,
    requiresApiKey: server.requiresApiKey,
    marketId: server.id,
    name: server.name,
    description: getRecommendationText(server.description, locale),
    source: server.sourceUrl,
    pkg: server.package,
    env: server.env,
    url: server.url,
  }))
  const entries =
    results ??
    curated.filter(
      (entry) =>
        (!offlineOnly || entry.offlineCapable) &&
        (category === 'all' || entry.category === category) &&
        [entry.name, entry.description, entry.pkg?.identifier, entry.pkg?.registryType, launch(entry).command]
          .join(' ')
          .toLowerCase()
          .includes(query.trim().toLowerCase()),
    )
  const categories = marketCategories.filter((key) => curated.some((entry) => entry.category === key))

  async function run(action: () => Promise<void>) {
    setBusy(true)
    try {
      await action()
    } catch (error) {
      toast({ description: sanitizeMcpError(error), variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }
  async function search() {
    const response = await fetch(
      'https://registry.modelcontextprotocol.io/v0.1/servers?version=latest&limit=50&search=' +
        encodeURIComponent(query.trim()),
      { signal: AbortSignal.timeout(15000) },
    )
    if (!response.ok) throw new Error('HTTP ' + response.status)
    const data: { servers: { server: RegistryServer }[] } = await response.json()
    setResults(data.servers.flatMap((item) => listing(item.server)))
  }
  async function checkUpdates() {
    const updates: Record<string, string> = {}
    for (const server of store.servers) {
      const pkg = server.marketPackage
      if (!pkg) continue
      const npm = pkg.registryType === 'npm'
      const name = encodeURIComponent(pkg.identifier)
      const url = npm
        ? 'https://registry.npmjs.org/' + name + '/latest'
        : 'https://pypi.org/pypi/' + name + '/json'
      const response = await fetch(url, { signal: AbortSignal.timeout(10000) })
      if (!response.ok) throw new Error(pkg.identifier + ' HTTP ' + response.status)
      const data = await response.json()
      const version: string = npm ? data.version : data.info.version
      if (
        marketPackage({ ...pkg, version }) &&
        version.localeCompare(pkg.version, 'en', { numeric: true }) > 0
      )
        updates[server.id] = version
    }
    setUpdates(updates)
    if (!Object.keys(updates).length) toast({ description: t('upToDate') })
  }
  async function install(entry: Listing) {
    const config = launch(entry)
    if (config.command) {
      const runtime = await inspectMcpRuntime(store.runtimePaths[config.command] || config.command)
      if (!runtime.checks.every((check) => check.installed)) {
        setMissing(config.command)
        return
      }
    }
    const old = store.servers.find((s) => s.id === entry.updateId)
    if (store.servers.some((s) => s.name === entry.name && s.id !== entry.updateId)) {
      throw new Error(t('duplicateName', { name: entry.name }))
    }
    if (
      entry.updateId &&
      (!old ||
        !entry.pkg ||
        !old.marketPackage ||
        entry.pkg.identifier !== old.marketPackage.identifier ||
        entry.pkg.registryType !== old.marketPackage.registryType ||
        updates[old.id] !== entry.pkg.version)
    ) {
      throw new Error(t('noServersFound'))
    }
    const server: MCPServerConfig = {
      ...old,
      ...config,
      env: old?.env ?? entry.env,
      id: old?.id ?? crypto.randomUUID(),
      createdAt: old?.createdAt ?? Date.now(),
      enabled: old?.enabled ?? true,
      name: entry.name,
      marketPackage: entry.pkg,
      marketId: old?.marketId ?? entry.marketId,
    }
    if (old) await store.updateServer(old.id, server)
    else await store.addServer(server)
    setPending(undefined)
    setMissing('')
    setUpdates({})
    if (server.enabled) {
      if (old) await mcpServerManager.reconnectServer(server)
      else await mcpServerManager.connectServer(server)
    }
    toast({ description: t(old ? 'serverUpdated' : 'serverAdded') })
  }
  const config = pending && launch(pending)
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <InputGroup className="min-w-40 flex-1">
          <InputGroupAddon>
            <Search />
          </InputGroupAddon>
          <InputGroupInput
            value={query}
            disabled={busy}
            onChange={(e) => {
              setQuery(e.target.value)
              setResults(null)
            }}
            placeholder={t('filterMarket')}
            aria-label={t('filterMarket')}
          />
        </InputGroup>
        <Button
          type="button"
          onClick={() => void run(search)}
          variant="outline"
          disabled={busy || !query.trim()}
        >
          {busy ? <Spinner /> : <Globe />}
          {t('searchRemote')}
        </Button>
        {!results && (
          <Button
            type="button"
            size="icon"
            variant="outline"
            disabled={loading}
            aria-label={t('refreshFeatured')}
            title={t('refreshFeatured')}
            onClick={() => {
              setCategory('all')
              setRefreshKey((value) => value + 1)
            }}
          >
            {loading ? <Spinner /> : <RefreshCw />}
          </Button>
        )}
        {store.servers.some((s) => s.marketPackage) && (
          <Button type="button" variant="outline" disabled={busy} onClick={() => void run(checkUpdates)}>
            {t('checkUpdates')}
          </Button>
        )}
      </div>
      {results ? (
        <div className="flex items-start gap-3">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              setResults(null)
              setQuery('')
              setCategory('all')
              setOfflineOnly(false)
            }}
          >
            {t('backFeatured')}
          </Button>
          <p className="text-xs leading-relaxed text-muted-foreground">{t('registryHelp')}</p>
        </div>
      ) : (
        <>
          <MarketplaceFilters
            label={t('featured')}
            total={curated.length}
            categories={categories.map((value) => ({ value, label: t(value) }))}
            category={category}
            onCategoryChange={setCategory}
            filterLabel={t('offlineOnly')}
            checked={offlineOnly}
            onCheckedChange={setOfflineOnly}
          />
          <p className="text-xs text-muted-foreground">{t('featuredHelp')}</p>
        </>
      )}
      {Object.keys(updates).length > 0 && (
        <ItemGroup className="gap-2">
          {store.servers.map(
            (s) =>
              s.marketPackage &&
              updates[s.id] && (
                <Item key={s.id} variant="outline">
                  <ItemContent>
                    <ItemTitle>
                      {s.name} · {s.marketPackage.version} → {updates[s.id]}
                    </ItemTitle>
                  </ItemContent>
                  <ItemActions>
                    <Button
                      onClick={() =>
                        setPending({
                          updateId: s.id,
                          name: s.name,
                          description: '',
                          pkg: { ...s.marketPackage!, version: updates[s.id] },
                        })
                      }
                    >
                      {t('update')}
                    </Button>
                  </ItemActions>
                </Item>
              ),
          )}
        </ItemGroup>
      )}
      <MarketplaceGrid loading={!results && loading} showSkeletons={!featured.length}>
        {entries.map((entry) => {
          const Icon = entry.category ? categoryIcons[entry.category] : Package
          const installed = store.servers.some(
            (s) =>
              (entry.marketId && entry.marketId === s.marketId) ||
              (entry.url && entry.url === s.url) ||
              (entry.pkg &&
                s.marketPackage?.identifier === entry.pkg.identifier &&
                s.marketPackage?.registryType === entry.pkg.registryType),
          )
          const source = entry.source
          return (
            <MarketplaceCard
              key={entry.marketId ?? entry.name}
              icon={Icon}
              name={entry.name}
              description={entry.description}
              installed={installed}
              busy={busy}
              installLabel={installed ? t('marketInstalled') : t('install')}
              onInstall={() => setPending(entry)}
              sourceLabel={t('source')}
              onSource={source ? () => void openUrl(source) : undefined}
            >
              <Badge variant="secondary">
                {launch(entry).command ?? 'HTTPS'} {entry.pkg?.version}
              </Badge>
              {entry.offlineCapable !== undefined && (
                <Badge variant="outline">{t(entry.offlineCapable ? 'offline' : 'online')}</Badge>
              )}
              {entry.requiresApiKey !== undefined && (
                <Badge variant="outline">{t(entry.requiresApiKey ? 'keyRequired' : 'keyless')}</Badge>
              )}
            </MarketplaceCard>
          )
        })}
      </MarketplaceGrid>
      {(results !== null || !loading) && entries.length === 0 && (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>{t('noServersFound')}</EmptyTitle>
          </EmptyHeader>
        </Empty>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="link"
          onClick={() => void openUrl('https://modelcontextprotocol.io/registry/quickstart')}
        >
          {t('publishServer')}
        </Button>
        <Button
          variant="link"
          onClick={() =>
            void openUrl(
              'https://github.com/codexu/note-gen/issues/new?title=MCP%20listing%20request&body=Name%3A%20%0ARepository%3A%20%0ARegistry%20entry%3A%20%0ALicense%3A%20%0ARequired%20permissions%3A%20',
            )
          }
        >
          {t('suggestServer')}
        </Button>
      </div>
      <Dialog
        open={!!pending}
        onOpenChange={(open) => {
          if (!open && !busy) {
            setMissing('')
            setPending(undefined)
          }
        }}
      >
        <DialogContent className="max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{pending?.name}</DialogTitle>
            <DialogDescription>{t('installWarning')}</DialogDescription>
          </DialogHeader>
          {pending?.source && <p className="break-all text-xs text-muted-foreground">{pending.source}</p>}
          <pre className="overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-3 text-xs">
            {config?.url ?? [config?.command, ...(config?.args ?? [])].join(' ')}
          </pre>
          {config?.env && <code className="text-xs">{JSON.stringify(config.env)}</code>}
          {missing && (
            <>
              <Alert variant="warning">
                <AlertDescription>{t('runtimeRequired', { command: missing })}</AlertDescription>
              </Alert>
              <RuntimeSheet focus={missing} />
            </>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                setMissing('')
                setPending(undefined)
              }}
            >
              {t('cancel')}
            </Button>
            <Button disabled={busy} onClick={() => pending && void run(() => install(pending))}>
              {busy && <Spinner />}
              {t('confirmInstall')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
