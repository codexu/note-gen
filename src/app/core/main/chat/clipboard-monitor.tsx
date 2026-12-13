"use client"
import { useTranslations } from 'next-intl'
import { Clipboard, ClipboardX } from 'lucide-react'
import { TooltipButton } from '@/components/tooltip-button'
import { useState, useEffect } from 'react'
import { Store } from '@tauri-apps/plugin-store'
import { ChatToolSwitch } from './chat-tool-item'

interface ClipboardMonitorProps {
  display?: 'icon' | 'panel'
}

export function ClipboardMonitor({ display = 'icon' }: ClipboardMonitorProps) {
  const t = useTranslations('record.chat.input.clipboardMonitor')
  const tTools = useTranslations('record.chat.input.toolsMenu')
  const [isEnabled, setIsEnabled] = useState(true)

  // Sync with store.json on mount
  useEffect(() => {
    const syncWithStore = async () => {
      try {
        const store = await Store.load('store.json')
        const storedValue = await store.get<boolean>('clipboardMonitor')

        // Only update if the stored value exists and is different from the current state
        if (storedValue !== undefined && storedValue !== isEnabled) {
          setIsEnabled(storedValue)
        }
      } catch (error) {
        console.error('Failed to load clipboard monitor state from store:', error)
      }
    }

    syncWithStore()
  }, [])

  const toggleClipboardMonitor = async () => {
    const newState = !isEnabled
    setIsEnabled(newState)
    const store = await Store.load('store.json')
    await store.set('clipboardMonitor', newState)
  }

  if (display === 'panel') {
    return (
      <ChatToolSwitch
        icon={Clipboard}
        title={tTools('clipboard.title')}
        description={tTools('clipboard.description')}
        checked={isEnabled}
        onCheckedChange={() => void toggleClipboardMonitor()}
      />
    )
  }

  return (
    <div>
      <TooltipButton
        variant={"ghost"}
        size="icon"
        icon={isEnabled ? <Clipboard className="size-4" /> : <ClipboardX className="size-4" />}
        tooltipText={isEnabled ? t('enable') : t('disable')}
        side="bottom"
        onClick={toggleClipboardMonitor}
      />
    </div>
  )
}
