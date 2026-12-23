'use client'

import Image from 'next/image'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'

export function MobileUserAvatar({ src, alt = '', className }: {
  src?: string | null
  alt?: string
  className: string
}) {
  const url = src?.trim()
  return (
    <Avatar key={url} className={className}>
      {url && <AvatarImage src={url} alt={alt} />}
      <AvatarFallback className="overflow-hidden bg-transparent">
        <Image src="/app-icon.png" alt="" width={56} height={56} loading="eager" className="size-full dark:invert" />
      </AvatarFallback>
    </Avatar>
  )
}
