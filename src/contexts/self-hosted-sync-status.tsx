'use client'

import { createContext, useContext, type ReactNode } from 'react'
import { useSelfHostedSyncStatus } from '@/hooks/use-self-hosted-sync-status'

const SyncStatusContext = createContext<ReturnType<typeof useSelfHostedSyncStatus> | null>(null)

// Runtime events aren't replayed when the menu opens or the active tab changes.
export function SelfHostedSyncStatusProvider({ children }: { children: ReactNode }) {
  const status = useSelfHostedSyncStatus()
  return <SyncStatusContext.Provider value={status}>{children}</SyncStatusContext.Provider>
}

export function useSharedSelfHostedSyncStatus() {
  const status = useContext(SyncStatusContext)
  if (!status) throw new Error('Missing SelfHostedSyncStatusProvider')
  return status
}
