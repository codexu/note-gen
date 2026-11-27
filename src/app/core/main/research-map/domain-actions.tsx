'use client'

// Fork（almanac ALMNC-96.3）：領域頁的操作列，目前只有「研究圖」。研究圖不可用、或這個領域沒有可投影的 MOC 就整列不出現。
import { useLayoutEffect, useRef } from 'react'
import { Waypoints } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { V3_BUTTON_SHAPE } from '@/components/v3/button-shape'
import { useResearchMapAvailable } from '@/lib/research-map/availability'
import { cn } from '@/lib/utils'
import useMocStore from '@/stores/moc'
import { openResearchMap, useResearchMapStore } from '@/stores/research-map'
import { captureReadingPosition, restoreReadingPosition } from '@/lib/research-map/reading-position'

function Actions({ domainId, mocId }: { domainId: string, mocId: string }) {
  const t = useTranslations('researchMap.actions')
  const button = useRef<HTMLButtonElement>(null)
  const takeReadingPosition = useResearchMapStore(state => state.takeReadingPosition)

  // 領域頁要等資料讀完才畫得出這一列，所以掛上來的時候內容已經在了，可以直接還原捲動位置。
  useLayoutEffect(() => {
    const position = takeReadingPosition(domainId)
    if (!position || !button.current) return
    restoreReadingPosition(button.current, position)
    button.current.focus({ preventScroll: true })
  }, [domainId, takeReadingPosition])

  return (
    <div role="group" aria-label={t('label')} className="mt-1 flex flex-wrap items-center gap-2">
      <button
        ref={button}
        type="button"
        className={cn(V3_BUTTON_SHAPE, 'inline-flex h-7 cursor-pointer items-center gap-1 border border-line px-2 text-ui-compact text-ink outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ink')}
        onClick={event => void openResearchMap({ mocId, originDomainId: domainId, position: captureReadingPosition(event.currentTarget) })}
      >
        <Waypoints className="size-3.5" aria-hidden />{t('open')}
      </button>
    </div>
  )
}

export function DomainActions({ domainId, mocId }: { domainId: string, mocId?: string }) {
  const available = useResearchMapAvailable()
  const projectable = useMocStore(state => Boolean(mocId) && state.mocs.some(moc => moc.isMoc && moc.id === mocId && Boolean(moc.path)))
  return available && projectable && mocId ? <Actions domainId={domainId} mocId={mocId} /> : null
}
