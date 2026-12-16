import { create } from 'zustand'
import { Store } from '@tauri-apps/plugin-store'
import type { MCPServerConfig, MCPServerState } from '@/lib/mcp/types'

interface MCPState {
  servers: MCPServerConfig[]
  serverStates: Map<string, MCPServerState>
  selectedServerIds: string[]
  runtimePaths: Record<string, string>
  initialized: boolean
  storageError?: string
  addServer: (server: MCPServerConfig) => Promise<void>
  addServers: (servers: MCPServerConfig[]) => Promise<void>
  updateServer: (id: string, updates: Partial<MCPServerConfig>) => Promise<void>
  deleteServer: (id: string) => Promise<void>
  toggleServerEnabled: (id: string) => Promise<void>
  setServerState: (id: string, state: MCPServerState) => void
  getServerState: (id: string) => MCPServerState | undefined
  setSelectedServers: (ids: string[]) => Promise<void>
  toggleServerSelection: (id: string) => Promise<void>
  clearSelectedServers: () => Promise<void>
  snapshotSelection: (workspace: string, conversation: number | null) => Promise<string[]>
  setScope: (workspace: string, conversation: number | null) => void
  saveDefault: () => Promise<void>
  promoteDraft: (id: number) => void
  setRuntimePath: (name: string, path: string) => Promise<void>
  initMcpData: () => Promise<void>
  loadMcpConfig: () => Promise<void>
}

export const useMcpStore = create<MCPState>((set, get) => {
  let queue = Promise.resolve()
  let loading: Promise<void> | undefined
  let workspaceKey = 'default'
  let draftKey = 'default'
  let scope = 'default'
  let selections: Record<string, string[]> = {}

  function selected(servers: MCPServerConfig[], key = scope, fallbackKey = workspaceKey) {
    const enabled = servers.filter(server => server.enabled).map(server => server.id)
    const override = selections[key] ?? selections[fallbackKey]
    // An explicit empty selection means this chat opted out of every service.
    if (!override) return enabled
    const available = new Set(enabled)
    return override.filter(id => available.has(id))
  }

  function save(action: (store: Store) => Promise<void>) {
    const run = queue.then(async () => {
      await get().initMcpData()
      if (!get().initialized) throw new Error(get().storageError || 'MCP settings unavailable')
      await action(await Store.load('store.json'))
      set({ storageError: undefined })
    })
    queue = run.catch(error => set({ storageError: String(error) }))
    return run
  }

  function change(transform: (servers: MCPServerConfig[]) => MCPServerConfig[]) {
    return save(async store => {
      const previous = get().servers
      const servers = transform(previous)
      const before = new Set(previous.filter(s => s.enabled).map(s => s.id))
      const enabled = new Set(servers.filter(s => s.enabled).map(s => s.id))
      const added = [...enabled].filter(id => !before.has(id))
      const changed = added.length > 0 || before.size !== enabled.size || servers.length < previous.length

      // Explicit chat and workspace selections are snapshots. Apply only the
      // settings delta so enabling one server never resets another server's switch.
      function reconcile(current: Record<string, string[]>) {
        return Object.fromEntries(Object.entries(current).map(([key, ids]) => {
          const kept = ids.filter(id => enabled.has(id) && before.has(id))
          return [key, [...kept, ...added]]
        }))
      }

      const current = selections
      const next = changed ? reconcile(current) : current
      await store.set('mcp.servers', servers)
      if (changed) await store.set('mcp.selections', next)
      await store.save()
      // Chat switches update optimistically while their own save waits in the queue.
      if (changed) selections = selections === current ? next : reconcile(selections)
      set({ servers, selectedServerIds: selected(servers) })
    })
  }

  function select(key: string, ids: string[]) {
    selections = { ...selections, [key]: ids }
    set({ selectedServerIds: selected(get().servers) })
    return save(async store => {
      await store.set('mcp.selections', selections)
      await store.save()
    })
  }

  async function load() {
    try {
      const store = await Store.load('store.json')
      const servers = await store.get<Array<MCPServerConfig & { onDemand?: boolean }>>('mcp.servers') ?? []
      // Drop the legacy flag in memory. The next configuration save removes it from disk.
      for (const server of servers) delete server.onDemand
      selections = await store.get<Record<string, string[]>>('mcp.selections') ?? {}
      const runtimePaths = await store.get<Record<string, string>>('mcp.runtimePaths') ?? {}
      set({ servers, runtimePaths, selectedServerIds: selected(servers), initialized: true, storageError: undefined })
    } catch (error) {
      set({ storageError: String(error), initialized: false })
    }
  }

  return {
    servers: [], serverStates: new Map(), selectedServerIds: [], initialized: false, runtimePaths: {},
    addServer: server => get().addServers([server]),
    addServers: additions => change(servers => {
      const names = new Set(servers.map(server => server.name))
      for (const server of additions) {
        if (names.has(server.name)) throw new Error(server.name)
        names.add(server.name)
      }
      return [...servers, ...additions]
    }),
    updateServer: (id, updates) => change(servers => servers.map(s => s.id === id ? { ...s, ...updates } : s)),
    deleteServer: async id => {
      await change(servers => servers.filter(server => server.id !== id))
      const serverStates = new Map(get().serverStates)
      serverStates.delete(id)
      set({ serverStates })
    },
    toggleServerEnabled: id => change(servers => servers.map(s => s.id === id ? { ...s, enabled: !s.enabled } : s)),
    setServerState: (id, state) => set({ serverStates: new Map(get().serverStates).set(id, state) }),
    getServerState: id => get().serverStates.get(id),
    setSelectedServers: ids => select(scope, ids),
    toggleServerSelection: id => {
      const ids = get().selectedServerIds
      return select(scope, ids.includes(id) ? ids.filter(other => other !== id) : [...ids, id])
    },
    clearSelectedServers: () => select(scope, []),
    snapshotSelection: async (workspace, conversation) => {
      if (!get().initialized) await get().initMcpData()
      return selected(get().servers, JSON.stringify([workspace, conversation]), JSON.stringify([workspace]))
    },
    setScope: (workspace, conversation) => {
      workspaceKey = JSON.stringify([workspace])
      draftKey = JSON.stringify([workspace, null])
      scope = JSON.stringify([workspace, conversation])
      set({ selectedServerIds: selected(get().servers) })
    },
    promoteDraft: id => {
      if (workspaceKey === 'default' || scope !== draftKey || !selections[draftKey]) return
      const ids = selections[draftKey]
      delete selections[draftKey]
      const [workspace] = JSON.parse(workspaceKey) as [string]
      // Keep the draft's opt-outs active while the chat gets its permanent ID.
      scope = JSON.stringify([workspace, id])
      void select(scope, ids).catch(() => undefined)
    },
    saveDefault: () => select(workspaceKey, get().selectedServerIds),
    setRuntimePath: (name, path) => save(async store => {
      const runtimePaths = { ...get().runtimePaths, [name]: path }
      await store.set('mcp.runtimePaths', runtimePaths)
      await store.save()
      set({ runtimePaths })
    }),
    loadMcpConfig: () => loading ??= load().finally(() => { loading = undefined }),
    initMcpData: async () => { if (!get().initialized) await get().loadMcpConfig() },
  }
})
