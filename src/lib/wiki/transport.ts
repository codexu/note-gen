import { getDb } from '@/db'
import { getInitialLibraryLocation, sameLibraryRoot } from '@/lib/self-hosted-sync/initial-library-choice'
import { getSelfHostedSyncRuntime } from '@/lib/self-hosted-sync/runtime'
import type { WikiSyncPhase } from '@/types/wiki'
import { captureWikiWorkspaceGuard } from './context'

async function currentLibraryBinding(localRoot: string) {
  const bindings = await (await getDb()).select<Array<{
    workspaceId: string; profileId: string; localRoot: string; epoch: string | null; state: string; profileState: string
  }>>(`select b.workspace_id as workspaceId, b.profile_id as profileId, b.local_root as localRoot,
      b.sync_epoch as epoch, b.binding_state as state, p.state as profileState
    from self_hosted_workspace_bindings b join self_hosted_sync_profiles p on p.id=b.profile_id
    where p.state in ('connected','reauthentication-required') and b.workspace_type='library' and b.local_root is not null
      and b.binding_state in ('bound','bootstrapping','epoch-changed','access-revoked','protocol-incompatible')
    order by p.state='connected' desc, b.binding_state in ('bound','bootstrapping','epoch-changed') desc`)
  return bindings.find(item => sameLibraryRoot(item.localRoot, localRoot))
}

/** Official and self-hosted libraries receive Wiki Markdown through the bound library's inbox. */
export async function getSelfHostedWikiTransport(manual = false) {
  const workspaceIsCurrent = captureWikiWorkspaceGuard()
  const { localRoot } = await getInitialLibraryLocation()
  const runtime = getSelfHostedSyncRuntime()
  let binding = await currentLibraryBinding(localRoot)
  if (manual && binding?.profileState === 'connected'
    && ['bound', 'bootstrapping', 'epoch-changed'].includes(binding.state) && workspaceIsCurrent()) {
    const { refreshSelfHostedSyncRuntime } = await import('@/lib/self-hosted-sync/lifecycle')
    await refreshSelfHostedSyncRuntime(undefined, undefined, 'manual-retry')
    await runtime.waitForCurrentRun()
    binding = await currentLibraryBinding(localRoot)
  }
  const received = binding && runtime.getReceivedLibrary(binding.workspaceId)
  const isCurrent = () => Boolean(binding?.profileState === 'connected' && binding.state === 'bound' && received && workspaceIsCurrent()
    && received.profileId === binding.profileId && received.epoch === binding.epoch
    && sameLibraryRoot(received.localRoot, localRoot) && runtime.getReceivedLibrary(binding.workspaceId) === received)
  const complete = isCurrent()
  // A running desktop dev session keeps its existing sync engine across hot reloads.
  const activity = binding && runtime.getLibraryActivity?.(binding.workspaceId)
  let error = activity?.phase === 'failed' ? activity.error : undefined
  if (binding?.profileState === 'reauthentication-required') error = 'SELF_HOSTED_SESSION_REQUIRED'
  else if (binding?.state === 'access-revoked') error = 'WIKI_SYNC_ACCESS_REVOKED'
  else if (binding?.state === 'protocol-incompatible') error = 'WIKI_SYNC_PROTOCOL_INCOMPATIBLE'
  const phase: WikiSyncPhase = error ? 'failed' : activity?.phase ?? (complete ? 'idle' : 'waiting')
  return { phase, error, complete, writable: complete && received?.writable === true, isCurrent }
}
