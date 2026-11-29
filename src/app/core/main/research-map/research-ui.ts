// Fork（almanac ALMNC-96.4）：研究圖頁面共用的樣式。只用 V3 token；沒有自訂顏色或動畫。
import { V3_BUTTON_SHAPE } from '@/components/v3/button-shape'
import { cn } from '@/lib/utils'

export const BUTTON = cn(V3_BUTTON_SHAPE, 'inline-flex h-7 cursor-pointer items-center gap-1 border border-line px-2 text-ui-compact text-ink outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ink disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent')
export const NOTICE = 'text-ui-compact leading-5 text-muted-ink'
export const TEXT = 'text-ui-compact leading-5 text-ink'
// 用原生勾選框：共用的 Checkbox 在 V3 下勾號和底色幾乎同色。
export const CHECKBOX = 'size-4 shrink-0 cursor-pointer accent-ink outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:cursor-default'
export const FIELD = 'h-8 min-w-0 rounded-(--r) border border-line bg-bg px-2 text-ui-compact text-ink outline-none focus-visible:ring-2 focus-visible:ring-ink'
