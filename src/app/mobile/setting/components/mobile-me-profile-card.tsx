'use client'

import type { ReactNode } from 'react'

import { cn } from '@/lib/utils'
import { MobileUserAvatar } from '@/app/mobile/components/mobile-user-avatar'
import { Badge } from '@/components/ui/badge'

interface MobileMeProfileCardProps {
  name: string
  avatarUrl?: string
  children: ReactNode
  providerName: string
  providerType: 'git' | 'storage' | 'cloud'
}

export function MobileMeProfileCard({
  name,
  avatarUrl = '',
  children,
  providerName,
  providerType,
}: MobileMeProfileCardProps) {
  const isGit = providerType === 'git'
  const isStorage = providerType === 'storage'
  const isCloud = providerType === 'cloud'

  return (
    <section
      className={cn(
        "mobile-dock-surface rounded-[1.35rem] p-4 transition-colors",
        isGit && "border-emerald-200/70 dark:border-emerald-900/70",
        isStorage && "border-sky-200/70 dark:border-sky-900/70",
        isCloud && "border-amber-200/70 dark:border-amber-900/70"
      )}
    >
      <div className="flex items-center gap-3">
        <MobileUserAvatar
          src={avatarUrl}
          alt={name}
          className="size-14"
          imageClassName={cn(
            "border",
            isGit && "border-emerald-200/80 dark:border-emerald-800/80",
            isStorage && "border-sky-200/80 dark:border-sky-800/80",
            isCloud && "border-amber-200/80 dark:border-amber-800/80"
          )}
        />
        <div className="min-w-0 flex-1">
          <p className="truncate text-base font-semibold">{name}</p>
          <Badge
            variant="outline"
            className={cn(
              "mt-1.5 max-w-full rounded-full px-2.5 py-0.5 text-xs",
              isGit && "border-emerald-200 bg-emerald-100/80 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200",
              isStorage && "border-sky-200 bg-sky-100/80 text-sky-700 dark:border-sky-800 dark:bg-sky-900/40 dark:text-sky-200"
            )}
          >
            <span className="truncate">{providerName}</span>
          </Badge>
        </div>
      </div>
      {children}
    </section>
  )
}
