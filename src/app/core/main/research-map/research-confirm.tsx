'use client'

// Fork（almanac ALMNC-96.4）：研究圖的確認視窗（刪除分支、放棄未儲存的變更）。
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'

export function ResearchConfirm({ open, title, description, cancel, confirm, onCancel, onConfirm, onClosed }: {
  open: boolean, title: string, description: string, cancel: string, confirm: string
  onCancel: () => void, onConfirm: () => void
  /** 視窗關掉後把焦點放回頁面裡（沒有 Trigger，Radix 不會自己放）。 */
  onClosed: () => void
}) {
  return (
    <AlertDialog open={open} onOpenChange={next => { if (!next) onCancel() }}>
      <AlertDialogContent onCloseAutoFocus={event => { event.preventDefault(); onClosed() }}>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription className="[overflow-wrap:anywhere]">{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{cancel}</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>{confirm}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
