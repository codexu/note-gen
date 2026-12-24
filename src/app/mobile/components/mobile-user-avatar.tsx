'use client'

import Image from 'next/image'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { cn } from '@/lib/utils'

export function MobileUserAvatar({ src, alt = '', className, imageClassName }: {
  src?: string | null
  alt?: string
  className: string
  imageClassName?: string
}) {
  const url = src?.trim()
  return (
    <Avatar key={url} className={cn('aspect-square rounded-none after:hidden', className)}>
      {url && <AvatarImage src={url} alt={alt} className={imageClassName} />}
      <AvatarFallback className="rounded-none bg-transparent">
        <Image src="/app-icon.png" alt="" width={56} height={56} loading="eager" className="size-full object-contain dark:invert" />
      </AvatarFallback>
    </Avatar>
  )
}
