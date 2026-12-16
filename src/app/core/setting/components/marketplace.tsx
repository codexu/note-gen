'use client'

import type { ReactNode } from 'react'
import { Check, Download, ExternalLink, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardHeader,
  CardTitle,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
} from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'

interface MarketplaceFiltersProps {
  label: string
  total: number
  categories: { value: string; label: string }[]
  category: string
  onCategoryChange: (category: string) => void
  filterLabel: string
  checked: boolean
  onCheckedChange: (value: boolean) => void
}

export function MarketplaceFilters({
  label,
  total,
  categories,
  category,
  onCategoryChange,
  filterLabel,
  checked,
  onCheckedChange,
}: MarketplaceFiltersProps) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <ToggleGroup
        className="max-w-full flex-wrap"
        type="single"
        variant="outline"
        spacing={1}
        size="sm"
        value={category}
        onValueChange={(key) => {
          if (key) onCategoryChange(key)
        }}
        aria-label={label}
      >
        <ToggleGroupItem value="all">
          {label} · {total}
        </ToggleGroupItem>
        {categories.map((item) => (
          <ToggleGroupItem key={item.value} value={item.value}>
            {item.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <Label>
        <Switch checked={checked} onCheckedChange={onCheckedChange} />
        {filterLabel}
      </Label>
    </div>
  )
}

export function MarketplaceGrid({
  loading,
  showSkeletons,
  children,
}: {
  loading: boolean
  showSkeletons: boolean
  children: ReactNode
}) {
  return (
    <ul className="grid grid-cols-1 gap-3 empty:hidden @2xl:grid-cols-2" aria-busy={loading}>
      {loading &&
        showSkeletons &&
        [0, 1, 2, 3].map((key) => (
          <li key={key}>
            <Skeleton className="h-40 w-full" />
          </li>
        ))}
      {children}
    </ul>
  )
}

interface MarketplaceCardProps {
  icon: LucideIcon
  name: string
  description: string
  installed: boolean
  busy?: boolean
  installLabel: string
  onInstall: () => void
  sourceLabel: string
  onSource?: () => void
  children: ReactNode
}

export function MarketplaceCard({
  icon: Icon,
  name,
  description,
  installed,
  busy,
  installLabel,
  onInstall,
  sourceLabel,
  onSource,
  children,
}: MarketplaceCardProps) {
  return (
    <li className="min-w-0">
      <Card size="sm" className="h-full">
        <CardHeader className="mobile-setting-inline-card-header">
          <CardTitle className="flex min-w-0 items-center gap-2">
            <Icon className="size-4 shrink-0" />
            <span className="truncate" title={name}>
              {name}
            </span>
          </CardTitle>
          <CardAction className="mobile-setting-inline-card-action">
            <Button
              size="sm"
              variant="outline"
              disabled={busy || installed}
              onClick={onInstall}
              aria-label={installLabel + ' · ' + name}
            >
              {installed ? <Check data-icon="inline-start" /> : <Download data-icon="inline-start" />}
              {installLabel}
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent className="flex-1">
          <CardDescription className="break-words">{description}</CardDescription>
        </CardContent>
        <CardFooter className="flex-wrap gap-2">
          {children}
          {onSource && (
            <Button
              size="icon-xs"
              variant="ghost"
              className="ml-auto"
              aria-label={sourceLabel + ' · ' + name}
              title={sourceLabel}
              onClick={onSource}
            >
              <ExternalLink />
            </Button>
          )}
        </CardFooter>
      </Card>
    </li>
  )
}
