'use client'

import { closestCenter, DndContext, PointerSensor, useSensor, useSensors } from '@dnd-kit/core'
import { horizontalListSortingStrategy, SortableContext } from '@dnd-kit/sortable'
import { ControlText } from '@/app/core/main/mark/control-text'
import { ControlRecording } from '@/app/core/main/mark/control-recording'
import { ControlScan } from '@/app/core/main/mark/control-scan'
import { ControlImage } from '@/app/core/main/mark/control-image'
import { ControlLink } from '@/app/core/main/mark/control-link'
import { ControlFile } from '@/app/core/main/mark/control-file'
import { ControlTodo } from '@/app/core/main/mark/control-todo'
import { useToolbarShortcuts } from '@/hooks/use-toolbar-shortcuts'
import { useDesktopOnboardingStore } from '@/stores/desktop-onboarding'
import type { RecordToolbarItem } from '@/stores/setting'
import { useRecordToolbarOrder } from '@/hooks/use-record-toolbar-order'
import { DraggableToolbarItem } from './draggable-toolbar-item'

const controls = {
  text: ({ shortcut }: { shortcut?: string }) => <ControlText setupCapturePath="/core/main" shortcut={shortcut} />,
  recording: ControlRecording,
  scan: ControlScan,
  image: ControlImage,
  link: ControlLink,
  file: ControlFile,
  todo: ControlTodo,
}

function isControl(id: string): id is keyof typeof controls {
  return Object.prototype.hasOwnProperty.call(controls, id)
}

const visibleControl = (item: RecordToolbarItem) => item.enabled && isControl(item.id)

export function RecordToolbar({ platform }: { platform: 'macos' | 'windows' | 'linux' }) {
  const { items: visible, reorder } = useRecordToolbarOrder(visibleControl)
  const showPractice = useDesktopOnboardingStore(state => state.attempt?.step === 'create-record')
  const showShortcuts = useToolbarShortcuts(platform, visible)
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { delay: 200, tolerance: 5 } }))

  return (
    <div className="flex min-w-0 items-center max-[720px]:overflow-x-auto scrollbar-hide" data-tauri-drag-region="false">
      {!visible.some(item => item.id === 'text') && (
        <ControlText setupCapturePath="/core/main" showTrigger={showPractice} />
      )}
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={reorder}>
        <SortableContext items={visible} strategy={horizontalListSortingStrategy}>
          {visible.map(({ id }, index) => {
            if (!isControl(id)) return null
            const Control = controls[id]
            return (
              <DraggableToolbarItem key={id} id={id} shortcutNumber={index + 1} showShortcut={showShortcuts && index < 9}>
                <Control
                  shortcut={index < 9 ? (platform === 'macos' ? '⌘ ' : 'Alt+') + (index + 1) : undefined}
                />
              </DraggableToolbarItem>
            )
          })}
        </SortableContext>
      </DndContext>
    </div>
  )
}
