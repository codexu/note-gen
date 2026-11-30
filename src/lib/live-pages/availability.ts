import { useUiV3 } from '@/lib/fork-ui'
import { checkIsTauri, isMobileDevice } from '@/lib/check'

export function useLivePagesSupported() {
  const v3 = useUiV3()
  return v3 && checkIsTauri() && !isMobileDevice()
}
