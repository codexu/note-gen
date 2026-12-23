'use client'

import { useTranslations } from 'next-intl'
import { Item, ItemMedia, ItemContent, ItemTitle, ItemDescription, ItemActions } from '@/components/ui/item'
import { Palette, Moon, Sun, SunMoon } from 'lucide-react'
import { useTheme } from "next-themes"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"

export function ThemeSettings({ mobile = false }: { mobile?: boolean }) {
  const t = useTranslations('settings.general.interface')
  const { theme, setTheme } = useTheme()
  const options = mobile ? ['system', 'light', 'dark'] as const : ['light', 'dark', 'system'] as const
  const icons = { system: SunMoon, light: Sun, dark: Moon }
  const activeTheme = theme || 'system'

  function handleThemeChange(value: string) {
    if (value) setTheme(value)
  }

  return (
    <Item variant="outline">
      <ItemMedia variant="icon"><Palette /></ItemMedia>
      <ItemContent>
        <ItemTitle>{t('theme.title')}</ItemTitle>
        <ItemDescription>{t('theme.desc')}</ItemDescription>
      </ItemContent>
      <ItemActions className="basis-full sm:ml-auto sm:basis-auto">
        <ToggleGroup
          type="single"
          variant="outline"
          value={activeTheme}
          onValueChange={handleThemeChange}
          aria-label={t('theme.title')}
          className="w-full sm:w-auto"
        >
          {options.map(value => {
            const Icon = icons[value]
            const label = t(`theme.options.${value}`)
            return (
              <ToggleGroupItem key={value} value={value} aria-label={label} className="flex-1 sm:flex-none">
                {!mobile && <Icon />}
                <span>{label}</span>
              </ToggleGroupItem>
            )
          })}
        </ToggleGroup>
      </ItemActions>
    </Item>
  )
}
