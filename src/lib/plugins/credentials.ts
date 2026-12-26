import { create } from 'zustand'
import { PluginError } from '@notegen/plugin-api'
import { invokePluginBackend } from './backend'
import { getPluginSourceIdentity, type InstalledPlugin } from './internal-types'

export interface CredentialBinding {
  pluginId: string
  publisher: string
  workspace: string
  origin: string
  alias: string
}

export function credentialBinding(plugin: InstalledPlugin, workspace: string, origin: string, alias: string): CredentialBinding {
  const publisher = getPluginSourceIdentity(plugin)
  if (!plugin.manifest.permissions['credentials.use']?.aliases.includes(alias) || !publisher || !workspace || !/^[\w.-]{1,64}$/.test(alias) || new URL(origin).origin !== origin || !origin.startsWith('https://')) {
    throw new PluginError('PermissionDenied', 'Invalid credential binding')
  }
  return { pluginId: plugin.manifest.id, publisher, workspace, origin, alias }
}

// Store references only, so uninstall can retry cleanup even when the keychain is locked.
const prefix = 'notegen.plugin.credential:'
function key(ref: CredentialBinding) { return prefix + JSON.stringify(ref) }

export function listCredentials(pluginId: string) {
  return Object.keys(localStorage).filter(name => name.startsWith(prefix)).flatMap(name => {
    try {
      const ref = JSON.parse(name.slice(prefix.length)) as CredentialBinding
      return ref.pluginId === pluginId ? [ref] : []
    } catch { return [] }
  })
}

export async function credentialAction(reference: CredentialBinding, action: 'set' | 'status' | 'delete', secret?: string) {
  const name = key(reference)
  if (action === 'set') localStorage.setItem(name, 'pending')
  const value = await invokePluginBackend<boolean>('plugin_credential', { reference, action, secret })
  if (action === 'delete') localStorage.removeItem(name)
  else if (action === 'set') localStorage.setItem(name, 'configured')
  return value
}

export async function removeCredentials(pluginId: string, workspace?: string, keep?: string[]) {
  for (const ref of listCredentials(pluginId)) {
    if ((!workspace || ref.workspace === workspace) && !keep?.includes(ref.origin)) await credentialAction(ref, 'delete')
  }
}

interface Prompt {
  reference: CredentialBinding
  confirm: (value: string) => Promise<void>
  cancel: () => void
}
export const useCredentialPrompt = create<{ prompt?: Prompt }>(() => ({}))

export function configureCredential(reference: CredentialBinding, current: () => Promise<void>, signal?: AbortSignal) {
  if (useCredentialPrompt.getState().prompt) throw new PluginError('Conflict', 'Credential prompt already open')
  if (signal?.aborted) throw new PluginError('Cancelled', 'Stopped')
  return new Promise<boolean>(resolve => {
    let ended = false
    const finish = (ok: boolean) => {
      if (ended) return
      ended = true
      signal?.removeEventListener('abort', cancel)
      useCredentialPrompt.setState({ prompt: undefined })
      resolve(ok)
    }
    const cancel = () => finish(false)
    signal?.addEventListener('abort', cancel, { once: true })
    useCredentialPrompt.setState({ prompt: {
      reference, cancel,
      async confirm(secret) {
        await current()
        if (ended) return
        await credentialAction(reference, 'set', secret)
        try {
          await current()
          if (ended) throw new PluginError('Cancelled', 'Cancelled')
        } catch (error) {
          await credentialAction(reference, 'delete')
          throw error
        }
        finish(true)
      },
    } })
  })
}
