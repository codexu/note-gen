import { webcrypto } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { renderV3, screen, waitFor } from '@/test/render-v3'
import type { AgentHandlerConfig } from '@/lib/agent/agent-handler'
import type { AgentRequestSnapshot } from './agent-session-context'
import zhTW from '../../../../../messages/zh-TW.json'

const notePath = 'Sample.md'
const workspacePath = '/vault'
const workspaceId = `custom:${workspacePath}`
const configure = vi.fn()
const configureAgent = vi.fn()
const loadProjects = vi.fn(async () => undefined)
const prepareCommander = vi.fn(async () => ({
  rolePrompt: 'Commander persona',
  transformTools: () => [],
  finish: async () => undefined,
}))

vi.mock('@tauri-apps/plugin-fs', async importOriginal => ({
  ...await importOriginal<typeof import('@tauri-apps/plugin-fs')>(),
  exists: async () => true,
}))
vi.mock('@tauri-apps/plugin-store', () => ({
  Store: { load: async () => ({ get: async () => undefined, set: async () => {}, save: async () => {} }) },
}))
vi.mock('@tauri-apps/plugin-os', () => ({ platform: () => 'macos' }))
vi.mock('@/lib/workspace', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/workspace')>(),
  getWorkspacePath: async () => ({ path: workspacePath, isCustom: true }),
  getFilePathOptions: async (path: string) => ({ path }),
}))
vi.mock('@/lib/ai/utils', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/ai/utils')>(),
  getAISettingsByModelId: async () => ({ model: 'test-model' }),
}))
vi.mock('@/stores/threads', () => ({
  default: {
    getState: () => ({
      loadProjects,
      claimDraftTag: async () => undefined,
      markCommanderThread: async () => undefined,
      tagMap: {},
      projectMap: {},
      archivedProjects: [],
    }),
  },
}))
vi.mock('@/lib/commander/sidebar-session', () => ({
  createDefaultSidebarDeps: async () => ({}),
  prepareSidebarCommanderRun: prepareCommander,
}))
vi.mock('./use-chat-agent-session', () => {
  const session = {
    configure,
    subscribe: () => () => {},
    setActiveRunner: () => {},
    prompt: (request: AgentRequestSnapshot) => configure.mock.lastCall?.[0].execute(request),
  }
  return { useChatAgentSession: () => ({ session, sessionId: 'fixture' }) }
})
vi.mock('@/lib/agent/agent-handler', () => ({
  AgentHandler: class {
    constructor(private config: AgentHandlerConfig) { configureAgent(config) }

    async execute() {
      const { config } = this
      const chat = (await import('@/stores/chat')).default
      // Treat the model/edit interaction as the boundary. It can only report an
      // applied practice edit when the editor tools are available for review.
      chat.getState().setAgentState({
        status: 'completed',
        traceEvents: [{ id: 'final', runId: 'practice-run', title: 'Final', type: 'final', status: 'success', timestamp: 1, message: 'Edited' }],
        changes: config.activeEditorOnly && config.permissionMode === 'ask' && !config.transformTools
          ? [{ id: 'edit', reversible: true, type: 'editor', target: notePath, workspacePath: workspaceId, before: 'Before', after: 'After', outcome: 'applied' }]
          : [],
      })
      await config.onComplete?.('Edited')
    }
  },
}))

const { ChatSend } = await import('./chat-send')
const { ChatV3Context } = await import('./chat-v3')
const { default: useSettingStore } = await import('@/stores/setting')
const { default: useChatStore } = await import('@/stores/chat')
const { default: useArticleStore } = await import('@/stores/article')
const { useDesktopOnboardingStore } = await import('@/stores/desktop-onboarding')

it('completes V3 practice from a reviewed sample-note edit without loading the Commander route', async () => {
  vi.stubGlobal('crypto', webcrypto)
  const attempt = { id: 'practice', workspaceId, notePath, step: 'ai-polish' as const }
  useDesktopOnboardingStore.setState({
    attempt,
    progress: {
      workspaceId, notePath, recordId: 1,
      steps: { 'create-record': true, 'organize-note': true, 'ai-polish': false },
    },
  })
  useSettingStore.setState({ primaryModel: 'fixture', workspacePath, agentPermissionMode: 'ask' })
  useArticleStore.setState({ activeFilePath: notePath, currentArticle: 'Before' })
  useChatStore.setState({
    conversations: [{ id: 1, title: 'Practice' }] as ReturnType<typeof useChatStore.getState>['conversations'],
    isTemporaryConversation: false,
    insert: vi.fn(async message => ({
      ...message, id: message.role === 'user' ? 10 : 11, conversationId: 1, createdAt: 1,
    })),
    saveChat: vi.fn(async () => undefined),
  })
  const onFailure = vi.fn()
  const { user } = renderV3(
    <ChatV3Context.Provider value>
      <ChatSend inputValue="Polish this practice note" guidedSend={{ attempt, onSent: vi.fn(), onFailure }} />
    </ChatV3Context.Provider>,
  )
  await user.click(screen.getByRole('button', { name: zhTW.record.chat.input.send }))
  await waitFor(() => expect(configureAgent).toHaveBeenCalled())
  expect(configureAgent.mock.lastCall?.[0]).toMatchObject({
    activeFilePath: notePath,
    activeEditorOnly: true,
    permissionMode: 'ask',
    rolePrompt: undefined,
    transformTools: undefined,
    requestConfirmation: expect.any(Function),
  })
  await waitFor(() => expect(useDesktopOnboardingStore.getState().completedStep).toBe('ai-polish'))
  expect(loadProjects).not.toHaveBeenCalled()
  expect(prepareCommander).not.toHaveBeenCalled()
  expect(onFailure).not.toHaveBeenCalled()
})
