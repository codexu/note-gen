'use client'

import dynamic from 'next/dynamic'
import { memo } from 'react'
import { useDesktopTitleBar } from '@/hooks/use-desktop-title-bar'
import { WindowTitleBar } from './window-title-bar'
import { ArrowUpCircle, BookOpen, Cog, PanelLeft, PanelRight, Settings, SquarePen } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useShallow } from 'zustand/react/shallow'
import { canTogglePanel, useSidebarStore } from '@/stores/sidebar'
import { useSettingsDialogStore } from '@/stores/settings-dialog'
import useUpdateStore from '@/stores/update'
import { useWikiNavigation } from '@/components/wiki/use-wiki-navigation'
import { PluginTitleBar } from './plugins/plugin-title-bar'
import { PinToggle } from './pin-toggle'
import { RecordToolbar } from './record-toolbar'
import { Kbd } from './ui/kbd'
import { Button } from './ui/button'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './ui/tooltip'

const DesktopMenu = dynamic(() => import('@/app/core/desktop-menu'), { ssr: false })

function PanelControls() {
  const t = useTranslations('navigation')
  const state = useSidebarStore(useShallow(s => ({
    leftSidebarVisible: s.leftSidebarVisible,
    centerPanelVisible: s.centerPanelVisible,
    rightSidebarVisible: s.rightSidebarVisible,
    toggleLeftSidebar: s.toggleLeftSidebar,
    toggleCenterPanel: s.toggleCenterPanel,
    toggleRightSidebar: s.toggleRightSidebar,
  })))
  const panels = [
    {
      id: 'left', Icon: PanelLeft, visible: state.leftSidebarVisible, toggle: state.toggleLeftSidebar,
      label: t(state.leftSidebarVisible ? 'hideLeftSidebar' : 'showLeftSidebar'),
    },
    {
      id: 'center', Icon: SquarePen, visible: state.centerPanelVisible, toggle: state.toggleCenterPanel,
      label: t(state.centerPanelVisible ? 'hideCenterPanel' : 'showCenterPanel'),
    },
    {
      id: 'right', Icon: PanelRight, visible: state.rightSidebarVisible, toggle: state.toggleRightSidebar,
      label: t(state.rightSidebarVisible ? 'hideRightSidebar' : 'showRightSidebar'),
    },
  ] as const
  return panels.map(({ id, Icon, visible, toggle, label }) => {
    const disabled = !canTogglePanel(state, id)
    return (
      <Tooltip key={id}>
        <TooltipTrigger asChild>
          <Button variant="ghost" size="icon" className="active:not-aria-[haspopup]:translate-y-0" disabled={disabled} aria-label={label} aria-pressed={visible} onClick={toggle}>
            <Icon className={visible ? undefined : 'opacity-30'} />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">{label}</TooltipContent>
      </Tooltip>
    )
  })
}

function TitleBarActions({ mac }: { mac: boolean }) {
  const t = useTranslations()
  const settingsOpen = useSettingsDialogStore(state => state.open)
  const updateVersion = useUpdateStore(state => state.hasUpdate ? state.update?.version : undefined)
  const { openFolder } = useWikiNavigation()
  const label = t(settingsOpen ? 'common.back' : 'common.settings')

  return (
    <div className="flex h-full shrink-0 items-center gap-0.5 px-2" data-tauri-drag-region="false">
      {updateVersion && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              size="sm"
              className="mr-1 gap-1 rounded-full px-2.5 text-xs max-[840px]:w-7 max-[840px]:p-0"
              onClick={() => useSettingsDialogStore.getState().openSettings('about')}
            >
              <ArrowUpCircle />
              <span className="max-[840px]:sr-only">{t('settings.about.updateButton')}</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{t('settings.about.updateDetailsTitle', { version: updateVersion })}</TooltipContent>
        </Tooltip>
      )}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button variant="ghost" size="icon" aria-label={t('wiki.open')} onClick={() => void openFolder()}><BookOpen /></Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">{t('wiki.title')}</TooltipContent>
      </Tooltip>
      <div className="flex items-center gap-0.5 max-[660px]:hidden">
        <PanelControls />
        <PinToggle />
      </div>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button data-settings-trigger variant="ghost" size="icon" aria-label={label}
            className={settingsOpen ? 'bg-primary/50 hover:bg-primary/60' : undefined}
            onClick={() => {
              const settings = useSettingsDialogStore.getState()
              if (settings.open) settings.closeSettings()
              else settings.openSettings()
            }}>
            {settingsOpen ? <Cog /> : <Settings />}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">
          {label}
          {!settingsOpen && <Kbd>{mac ? '⌘ ,' : 'Ctrl+,'}</Kbd>}
        </TooltipContent>
      </Tooltip>
    </div>
  )
}

export const TitleBar = memo(function TitleBar({ minimal = false, menuReady }: { minimal?: boolean; menuReady: boolean }) {
  const system = useDesktopTitleBar()
  if (!system) return null
  const mac = system === 'macos'
  return (
    <TooltipProvider>
      <WindowTitleBar system={system} className="fixed inset-x-0 top-0 z-40">
        {!minimal && (
          <>
            {menuReady && <DesktopMenu mac={mac} />}
            <div className="min-w-0 shrink-0 px-2 max-[720px]:shrink" data-tauri-drag-region="false">
              <RecordToolbar platform={system} />
            </div>
            <PluginTitleBar location="title-bar-left" />
          </>
        )}
        <div className="flex min-w-10 flex-1 items-center justify-center self-stretch px-2 lg:px-[60px]" data-tauri-drag-region>
          {!minimal && <PluginTitleBar location="title-bar-center" />}
        </div>
        {!minimal && (
          <>
            <PluginTitleBar location="title-bar-right" />
            <TitleBarActions mac={mac} />
          </>
        )}
      </WindowTitleBar>
    </TooltipProvider>
  )
})
