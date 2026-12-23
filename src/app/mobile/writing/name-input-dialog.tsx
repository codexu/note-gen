'use client'

import { useTranslations } from 'next-intl'
import { validateFileTreeName } from '@/app/core/main/file/file-tree-action-policy'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { Input } from '@/components/ui/input'
import { useId, useRef } from 'react'
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from '@/components/responsive-dialog'

interface NameInputDialogProps {
  location: string
  original?: string
  isAttachment?: boolean
  unchanged?: boolean
  errorMessage: string
  failed: boolean
  open: boolean
  title: string
  placeholder?: string
  confirmText: string
  cancelText: string
  value: string
  loading?: boolean
  onChange: (value: string) => void
  onConfirm: () => void
  onOpenChange: (open: boolean) => void
}

export function NameInputDialog({
  location,
  original,
  isAttachment,
  unchanged,
  errorMessage,
  failed,
  open,
  title,
  placeholder,
  confirmText,
  cancelText,
  value,
  loading = false,
  onChange,
  onConfirm,
  onOpenChange,
}: NameInputDialogProps) {
  const t = useTranslations('article.file.error')
  const feedback = useTranslations('mobileFeedback')
  const error = validateFileTreeName(value)
  const inputRef = useRef<HTMLInputElement | null>(null)

  const hintId = useId()
  const validation = error === 'invalid' ? t('invalidName') : errorMessage
  const message = validation || (failed ? feedback('writeFailed') : '')
  const disabled = !!(loading || unchanged || error || validation)
  const errorId = useId()

  function focusName(event: Event) {
    event.preventDefault()
    const input = inputRef.current
    if (!input) return
    input.focus({ preventScroll: true })
    if (original) {
      // Keep an attachment extension outside the initial selection.
      const dot = original.lastIndexOf('.')
      const end = isAttachment && dot > 0 ? dot : value.length
      input.setSelectionRange(0, end)
    }
  }

  return (
    <ResponsiveDialog open={open} onOpenChange={next => { if (!loading) onOpenChange(next) }}>
      <ResponsiveDialogContent className="p-4 sm:max-w-sm" onOpenAutoFocus={focusName} aria-describedby={hintId}>
        <ResponsiveDialogHeader className="px-0 pt-0">
          <ResponsiveDialogTitle>{title}</ResponsiveDialogTitle>
          <p id={hintId} className="truncate text-sm text-muted-foreground" title={location}>{location}</p>
        </ResponsiveDialogHeader>
        <Input
          ref={inputRef}
          aria-label={title}
          aria-invalid={!!validation}
          aria-describedby={message ? errorId : undefined}
          readOnly={loading}
          enterKeyHint="done"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return
            if (event.key === 'Enter') {
              event.preventDefault()
              if (!disabled && !event.repeat) onConfirm()
            }
          }}
        />
        {message && <p id={errorId} role="status" className="pt-2 text-sm wrap-anywhere text-danger-text">{message}</p>}
        <ResponsiveDialogFooter className="flex-row justify-end gap-2 sm:space-x-0">
          <Button
            variant="outline"
            size="sm"
            disabled={loading}
            onClick={() => onOpenChange(false)}
          >
            {cancelText}
          </Button>
          <Button
            size="sm"
            onClick={onConfirm}
            disabled={disabled}
            aria-busy={loading}
          >
            {loading && <Spinner />}
            {failed ? feedback('retry') : confirmText}
          </Button>
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}
