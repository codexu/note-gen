'use client'

import { ErrorRecovery } from '@/components/error-recovery'
import { useAppLaunchReady } from '@/components/app-launch'

export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  useAppLaunchReady(true)
  return <ErrorRecovery error={error} reset={reset} />
}
