'use client'

// Fork（almanac ALMNC-96.3）：研究圖覆蓋層的開關。由 home-service 掛一次；和其他覆蓋層的互斥也在那裡接。
import { useEffect } from 'react'
import { useResearchMapAvailable } from '@/lib/research-map/availability'
import useSettingStore from '@/stores/setting'
import { useResearchMapStore } from '@/stores/research-map'
import { ResearchMapPage } from './research-map-page'

export function ResearchMapScreen() {
  const available = useResearchMapAvailable()
  const visible = useResearchMapStore(state => state.visible)
  const hide = useResearchMapStore(state => state.hide)

  // 關掉實驗開關或切回 classic：收起來，不能留一個看不到卻還算開著的覆蓋層。
  useEffect(() => {
    if (visible && !available) hide()
  }, [visible, available, hide])

  // 畫面上的圖屬於開啟時的筆記庫；換庫就收起來。
  useEffect(() => useSettingStore.subscribe((state, previous) => {
    if (state.workspacePath !== previous.workspacePath && useResearchMapStore.getState().visible) hide()
  }), [hide])

  return available && visible ? <ResearchMapPage /> : null
}
