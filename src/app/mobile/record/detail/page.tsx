'use client'

import { useSearchParams } from 'next/navigation'
import { MobileRecordWorkspace } from '@/app/mobile/record/mobile-record-detail'

export default function MobileRecordDetailPage() {
  const searchParams = useSearchParams()
  const markId = Number(searchParams.get('id'))

  return <MobileRecordWorkspace markId={markId} isActive />
}
