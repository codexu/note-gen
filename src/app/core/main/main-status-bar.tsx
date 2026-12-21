'use client'

import { useLayoutEffect, useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import useSettingStore, { useSettingsHydrationStore } from '@/stores/setting'
import { ChatFooter } from './chat/chat-footer'
import { FileFooter } from './file/file-footer'
import { PluginStatusBarCenter } from '@/components/plugins/plugin-status-bar-center'
import { UnifiedSyncStatus } from './unified-sync-status'
import { SelfHostedSyncStatusProvider } from '@/contexts/self-hosted-sync-status'
import { StatusBarItem, StatusBarSpacer, useStatusBarOrder } from './status-bar-order'

const EDITOR_STATUS_SLOT_ID = 'main-editor-status-slot'

export function MainStatusBar() {
  const settingsReady = useSettingsHydrationStore(state => state.status === 'ready')
  const primaryBackupMethod = useSettingStore(state => state.primaryBackupMethod)
  const loadOrder = useStatusBarOrder(state => state.load)
  useEffect(() => { void loadOrder() }, [loadOrder])
  return (
    <footer className="scrollbar-hide flex h-7 min-h-7 shrink-0 items-center gap-2 overflow-x-auto overflow-y-hidden border-t border-border bg-background px-2 text-xs text-muted-foreground">
      {settingsReady && primaryBackupMethod !== 'local' && (
        <StatusBarItem id="system:sync" rank={0}>
          <SelfHostedSyncStatusProvider>
            <UnifiedSyncStatus />
          </SelfHostedSyncStatusProvider>
        </StatusBarItem>
      )}
      <StatusBarItem id="system:workspace" rank={10}>
        <FileFooter />
      </StatusBarItem>
      <StatusBarSpacer id="spacer:before-plugins" rank={15} />
      <div
        id={EDITOR_STATUS_SLOT_ID}
        className="contents"
      />
      <PluginStatusBarCenter />
      <StatusBarSpacer id="spacer:after-plugins" rank={85} />
      <ChatFooter embedded />
    </footer>
  )
}

export function MainStatusBarPortal({
  active = true,
  inline = false,
  children,
}: {
  active?: boolean
  inline?: boolean
  children: ReactNode
}) {
  const [target, setTarget] = useState<HTMLElement | null>(null)

  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => setTarget(document.getElementById(EDITOR_STATUS_SLOT_ID)))
    return () => cancelAnimationFrame(frame)
  }, [])

  if (inline) return children
  if (!active || !target) return null
  return createPortal(children, target)
}
