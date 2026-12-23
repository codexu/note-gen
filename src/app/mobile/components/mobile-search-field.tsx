'use client'

import { useRef } from 'react'
import { CircleX, Search } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

interface MobileSearchFieldProps {
  value: string
  onChange: (value: string) => void
  placeholder: string
}

export function MobileSearchField({ value, onChange, placeholder }: MobileSearchFieldProps) {
  const input = useRef<HTMLInputElement>(null)
  const t = useTranslations('search')

  return (
    <div className="mobile-search-field relative min-w-0 w-full">
      <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        ref={input}
        role="searchbox"
        value={value}
        enterKeyHint="search"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        onChange={event => onChange(event.target.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return
          if (event.key === 'Enter') {
            event.preventDefault()
            event.currentTarget.blur()
          }
        }}
        aria-label={placeholder}
        placeholder={placeholder}
        className="h-11 rounded-xl border-transparent bg-muted pl-9 pr-11 shadow-none"
      />
      {value && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={t('clear')}
          className="absolute inset-y-0 right-0 text-muted-foreground"
          onPointerDown={event => event.preventDefault()}
          onClick={() => {
            onChange('')
            input.current?.focus({ preventScroll: true })
          }}
        >
          <CircleX />
        </Button>
      )}
    </div>
  )
}
