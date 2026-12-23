import { isMobileDevice } from './check'
import { useSidebarStore } from '@/stores/sidebar'

type RecordRouter = {
  replace: (path: string) => void
}

export function showRecordSidebar() {
  const { leftSidebarVisible, setLeftSidebarTab, toggleLeftSidebar } = useSidebarStore.getState()
  if (!leftSidebarVisible) void toggleLeftSidebar()
  void setLeftSidebarTab('notes')
}

/**
 * 记录完成后的导航处理
 * 桌面端：切换到记录 tab
 * 移动端：跳转到记录页面
 */
export function handleRecordComplete(router?: RecordRouter) {
  const isMobile = isMobileDevice()
  
  if (isMobile) {
    // 移动端：跳转到记录页面
    if (router) {
      router.replace('/mobile/record')
    } else if (typeof window !== 'undefined') {
      window.location.replace(new URL('/mobile/record', window.location.href))
    }
  } else {
    // 桌面端：切换到记录 tab
    showRecordSidebar()
  }
}
