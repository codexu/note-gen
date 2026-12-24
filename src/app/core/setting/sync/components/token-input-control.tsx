'use client'

import { open } from '@tauri-apps/plugin-shell'
import { CircleAlert, ExternalLink, Eye, EyeOff } from 'lucide-react'
import { createContext, useContext, useId } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { OpenBroswer } from '@/components/open-broswer'
import { Button } from '@/components/ui/button'
import { FieldLabel } from '@/components/ui/field'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group'
import { SyncHint } from './sync-hint'

export type TokenFeedback =
  | { status: 'checking' | 'verified' }
  | { status: 'failed'; message: string; invalid: boolean; retry: () => void }

export const TokenFeedbackContext = createContext<TokenFeedback | null>(null)

interface TokenInputControlProps {
  label: string
  hint?: string
  value: string
  onChange: React.ChangeEventHandler<HTMLInputElement>
  visible: boolean
  onVisibleChange: (visible: boolean) => void
  tokenUrl: string
  placeholder: string
  disabled?: boolean
  saving?: boolean
  docsSection?: 'image-hosting'
}

export function TokenInputControl({
  label,
  hint,
  value,
  onChange,
  visible,
  onVisibleChange,
  tokenUrl,
  placeholder,
  disabled = false,
  saving = false,
  docsSection,
}: TokenInputControlProps) {
  const inputId = useId()
  const errorId = useId()
  const tokenFeedback = useContext(TokenFeedbackContext)
  const feedback: TokenFeedback | null = disabled || !value.trim() ? null
    : saving ? { status: 'checking' } : tokenFeedback
  const status = feedback?.status
  const error = feedback?.status === 'failed' ? feedback : null
  const locale = useLocale()
  const t = useTranslations()
  const docsLocale = locale === 'zh' || locale === 'zh-TW' ? 'cn' : 'en'

  return (
    <div className="flex flex-col gap-2" data-sync-step-state={status} aria-busy={status === 'checking'}>
      <div className="flex items-center gap-1">
        <FieldLabel htmlFor={inputId}>{label}</FieldLabel>
        {hint && <SyncHint text={hint} />}
      </div>
      <InputGroup className="h-10 bg-background/80" aria-invalid={error?.invalid || undefined}>
        <InputGroupInput
          id={inputId}
          value={value}
          onChange={onChange}
          type={visible ? 'text' : 'password'}
          placeholder={placeholder}
          disabled={disabled}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          aria-describedby={error ? errorId : undefined}
        />
        <InputGroupAddon align="inline-end" className="shrink-0 gap-1 py-0">
          <InputGroupButton
            size="icon-sm"
            onClick={() => onVisibleChange(!visible)}
            aria-label={t('settings.sync.toggleTokenVisibility')}
            aria-pressed={visible}
            title={t('settings.sync.toggleTokenVisibility')}
            disabled={disabled}
          >
            {visible ? <Eye /> : <EyeOff />}
          </InputGroupButton>
          <span aria-hidden className="h-4 w-px bg-border" />
          <InputGroupButton
            size="sm"
            className="h-8 gap-1.5 px-2 text-foreground"
            disabled={tokenUrl === '#'}
            onClick={() => void open(tokenUrl)}
          >
            {t('settings.sync.newToken')}
            <ExternalLink aria-hidden className="size-3.5" />
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
      {error && (
        <div className="flex items-start gap-1.5 text-sm text-destructive">
          <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
          <p id={errorId} role="alert" className="min-w-0 flex-1">{error.message}</p>
          <Button type="button" variant="link" size="sm" className="h-auto px-1 text-inherit underline"
            onClick={error.retry}>{t('syncOverview.retry')}</Button>
        </div>
      )}
      {docsSection && (
        <OpenBroswer
          url={`https://notegen.top/${docsLocale}/docs/settings/${docsSection}#token-permissions-guide`}
          title={t('settings.sync.tokenPermissionGuide')}
          className="text-sm text-blue-500 hover:underline"
        />
      )}
    </div>
  )
}
