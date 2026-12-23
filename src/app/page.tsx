'use client'
import { mobileLaunchRoute } from '@/lib/mobile-routes'
import { Store } from '@tauri-apps/plugin-store'
import { useRouter  } from 'next/navigation'
import { useEffect } from 'react'
import { isMobileDevice } from '@/lib/check'

export default function Home() {
  const router = useRouter()
  async function init() {
    const store = await Store.load('store.json')
    let currentPage = await store.get<string>('currentPage')
    if (currentPage?.startsWith('/core/knowledge') || currentPage?.startsWith('/mobile/knowledge')) {
      currentPage = isMobileDevice() ? '/mobile/chat' : '/core/main'
      await store.set('currentPage', currentPage)
      await store.save()
    }
    
    if (isMobileDevice()) {
      router.replace(mobileLaunchRoute(currentPage))
    } else {
      // PC 端逻辑：将旧路径重定向到新的 /core/main
      if (
        currentPage === '/core/article' ||
        currentPage === '/core/record' ||
        currentPage === '/core/search'
      ) {
        currentPage = '/core/main'
        await store.set('currentPage', '/core/main')
        await store.save()
      }
      
      if (!currentPage?.includes('/mobile')) {
        router.push(currentPage || '/core/main')
      } else {
        router.push('/core/main')
      }
    }
  }
  useEffect(() => {
    void init().catch(error => {
      console.error('Failed to restore launch page:', error)
      router.replace(isMobileDevice() ? '/mobile/chat' : '/core/main')
    })
  }, [router])
}
