'use client'

import { mobileHaptic } from '@/lib/mobile-haptics'
import { Plus, Square } from 'lucide-react'
import { mobileTabs, type MobileTab } from '@/lib/mobile-routes'
import { tabIcons, tabLabels, useMobileNavigation } from '@/app/mobile/components/mobile-navigation'
import dynamic from 'next/dynamic'
import { useTranslations } from 'next-intl'
import { useEffect, useRef, useState } from 'react'

import {
  InteractiveMenu,
  type InteractiveMenuItem,
} from '@/components/ui/modern-mobile-menu'
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
} from '@/components/ui/drawer'
import { MobileRecordTools } from '@/components/mobile-record-tools'
import type { OrganizeNotesHandle } from '@/app/core/main/mark/organize-notes'
import useRecordingStore from '@/stores/recording'
import emitter from '@/lib/emitter'
const OrganizeNotes = dynamic(
  () => import('@/app/core/main/mark/organize-notes').then(module => module.OrganizeNotes),
  { ssr: false },
)

type FootbarItem = InteractiveMenuItem & {
  id: MobileTab | 'quick-action'
}

function formatRecordingDuration(seconds: number) {
  const mins = Math.floor(seconds / 60)
  const secs = seconds % 60
  return `${mins}:${secs.toString().padStart(2, '0')}`
}

export function AppFootbar() {
  const { active, pending, select, prefetch } = useMobileNavigation()
  const t = useTranslations()
  const [quickActionOpen, setQuickActionOpen] = useState(false)
  const organizeRef = useRef<OrganizeNotesHandle>(null)
  useEffect(() => {
    const organize = () => organizeRef.current?.openOrganize()
    emitter.on('toolbar-organize', organize)
    return () => emitter.off('toolbar-organize', organize)
  }, [])
  const pendingAction = useRef<'text' | 'link' | 'todo' | 'organize' | null>(null)
  const dockSwipeStartRef = useRef<{ x: number; y: number; finger: number } | null>(null)
  const suppressDockClickRef = useRef(false)
  const isRecording = useRecordingStore(state => state.isRecording)
  const recordingDuration = useRecordingStore(state => state.recordingDuration)
  const items: FootbarItem[] = mobileTabs.map(id => ({
    id, label: t(`navigation.mobileDock.${tabLabels[id]}`), icon: tabIcons[id],
  }))
  items.splice(2, 0, {
    id: 'quick-action',
    label: isRecording ? formatRecordingDuration(recordingDuration) : t('navigation.mobileDock.quickRecord'),
    icon: isRecording ? Square : Plus,
    isQuickAction: true,
  })
  const routeActiveIndex = items.findIndex(item => item.id === active)

  function menuHandler(item: FootbarItem) {
    pendingAction.current = null
    if (item.id === 'quick-action') {
      mobileHaptic('selection')
      if (isRecording) {
        setQuickActionOpen(false)
        emitter.emit('toolbar-stop-recording')
        return
      }
      setQuickActionOpen(open => !open)
      return
    }
    setQuickActionOpen(false)
    select(item.id)
  }

  function handleDockTouchStart(event: React.TouchEvent<HTMLDivElement>) {
    suppressDockClickRef.current = false
    const target = event.target
    if (
      quickActionOpen
      || event.touches.length !== 1
      || (target instanceof Element && target.closest('[data-quick="true"]'))
    ) {
      dockSwipeStartRef.current = null
      return
    }

    const touch = event.touches[0]
    dockSwipeStartRef.current = touch.clientX <= 24 || touch.clientX >= window.innerWidth - 24
      ? null : { x: touch.clientX, y: touch.clientY, finger: touch.identifier }
  }

  function handleDockTouchEnd(event: React.TouchEvent<HTMLDivElement>) {
    const start = dockSwipeStartRef.current
    dockSwipeStartRef.current = null
    if (!start || event.touches.length || event.changedTouches.length !== 1
      || event.changedTouches[0].identifier !== start.finger) return

    const touch = event.changedTouches[0]
    const deltaX = touch.clientX - start.x
    const deltaY = touch.clientY - start.y
    if (Math.abs(deltaX) < 56 || Math.abs(deltaX) <= Math.abs(deltaY) * 1.4) return

    suppressDockClickRef.current = true
    const current = pending ?? active
    if (!current) return
    const tab = mobileTabs[mobileTabs.indexOf(current) + (deltaX < 0 ? 1 : -1)]
    if (tab) select(tab)
  }

  function handleDockClickCapture(event: React.MouseEvent<HTMLDivElement>) {
    if (!suppressDockClickRef.current || event.detail === 0) return
    event.preventDefault()
    event.stopPropagation()
    suppressDockClickRef.current = false
  }

  function handleMobileOrganize() {
    pendingAction.current = 'organize'
    setQuickActionOpen(false)
  }

  return (
    <div className="flex h-full w-full items-center justify-center">
      <div
        className="h-full w-full touch-pan-y"
        onTouchStart={handleDockTouchStart}
        onTouchEnd={handleDockTouchEnd}
        onTouchCancel={() => { dockSwipeStartRef.current = null }}
        onClickCapture={handleDockClickCapture}
      >
        <InteractiveMenu
          activeIndex={routeActiveIndex}
          pendingIndex={items.findIndex(item => item.id === pending)}
          label={t('navigation.navigate')}
          quickActionOpen={quickActionOpen}
          recordingLabel={isRecording ? t('recording.stopAndSave') : undefined}
          items={items}
          onPressStart={index => {
            const item = items[index]
            if (item && item.id !== 'quick-action') prefetch(item.id)
          }}
          onActiveIndexChange={index => {
            const item = items[index]
            if (item) void menuHandler(item)
          }}
        />
      </div>
      <Drawer open={quickActionOpen} onOpenChange={setQuickActionOpen}>
        <DrawerContent
          onCloseAutoFocus={event => {
            if (!pendingAction.current) return
            event.preventDefault()
            // Wait for the drawer's modal/focus locks to be released before
            // mounting the dialog. A frame after setOpen(false) is too early
            // because the drawer remains mounted during its exit animation.
            window.requestAnimationFrame(() => {
              if (!pendingAction.current) return
              const action = pendingAction.current
              pendingAction.current = null
              if (action === 'organize') organizeRef.current?.openOrganize()
              else emitter.emit(`toolbar-shortcut-${action}`, undefined)
            })
          }}
        >
          <DrawerHeader className="pb-1">
            <DrawerTitle>{t('navigation.quickRecord')}</DrawerTitle>
          </DrawerHeader>
          <div className="px-2 pb-[calc(0.5rem+var(--mobile-safe-bottom))]">
            <MobileRecordTools
              onClose={() => setQuickActionOpen(false)}
              onOrganize={handleMobileOrganize}
              onOpenForm={action => {
                pendingAction.current = action
                setQuickActionOpen(false)
              }}
            />
          </div>
        </DrawerContent>
      </Drawer>
      <OrganizeNotes ref={organizeRef} />
    </div>
  )
}
