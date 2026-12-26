import type { PluginPermissionDeclaration } from '@notegen/plugin-api'

// Bridge to the installed 0.1.14 package until the matching SDK is on npm.
declare module '@notegen/plugin-api' {
  interface PluginPermissionDeclarations {
    'credentials.use'?: PluginPermissionDeclaration<'application'> & { aliases: readonly string[]; description: string }
    'chat.message.read'?: PluginPermissionDeclaration<'application'>
    'tasks.schedule'?: PluginPermissionDeclaration<'application'>
    'chat.context.provide'?: PluginPermissionDeclaration<'application'>
  }
  interface PluginNetworkRequest { credential?: string; credentialScheme?: 'Bearer' | 'Token' }
  interface OpenOrCreateResult { stableId?: string }
  interface NoteSnapshot { stableId?: string }
  interface NoteEntry { stableId?: string }
  interface WriteNoteResult { stableId?: string }
  interface NoteChangeEvent { stableId?: string }
}

export const mainCapabilities = ['credentials', 'chat-message-read', 'scheduled-tasks', 'chat-context', 'stable-note-id', 'note-query', 'note-patch', 'workspace-vectors', 'credential-token', 'embedded-views', 'workspace-views', 'contextual-views', 'editor-actions', 'records', 'chat-draft', 'ai-generation', 'ui-prompts', 'document-rendering', 'document-preview', 'html-export', 'html-copy', 'clipboard-write', 'file-export', 'editor-styles', 'terminal', 'related-notes-search']
export const editorCapabilities = ['document-rendering', 'html-export', 'html-copy', 'clipboard-write', 'file-export', 'editor-styles']
export const hostApiVersion: string = '0.1.13'
