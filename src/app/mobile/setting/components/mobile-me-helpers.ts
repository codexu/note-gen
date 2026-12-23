import { format, startOfWeek } from 'date-fns'

import type { ActivityCalendarData } from '@/lib/activity/types'

type SyncProvider = 'local' | 'github' | 'gitee' | 'gitlab' | 'gitea' | 's3' | 'webdav' | 'cloudFolder' | 'selfHosted'

interface BuildProfileCardDataInput {
  primaryBackupMethod: SyncProvider
  githubUser?: { login?: string | null; name?: string | null; avatar_url?: string | null }
  giteeUser?: { login?: string | null; name?: string | null; avatar_url?: string | null }
  gitlabUser?: { username?: string | null; name?: string | null; avatar_url?: string | null }
  giteaUser?: { login?: string | null; full_name?: string | null; avatar_url?: string | null }
  fallbackName: string
  fallbackSubtitle: string
  streak: number
  streakLabel: string
}

function toTitleCase(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1)
}

export function getCurrentWeekActivityCount(data: ActivityCalendarData | null) {
  if (!data) return 0

  const cursor = startOfWeek(data.generatedAt, { weekStartsOn: 1 })
  let total = 0
  for (let index = 0; index < 7; index++) {
    total += data.days.get(format(cursor, 'yyyy-MM-dd'))?.totalCount ?? 0
    cursor.setDate(cursor.getDate() + 1)
  }
  return total
}

export function getCurrentActivityStreak(data: ActivityCalendarData | null) {
  if (!data) return 0

  const cursor = new Date(data.generatedAt)
  let streak = 0
  while (data.days.has(format(cursor, 'yyyy-MM-dd'))) {
    streak += 1
    cursor.setDate(cursor.getDate() - 1)
  }
  return streak
}

export function buildProfileCardData({
  primaryBackupMethod,
  githubUser,
  giteeUser,
  gitlabUser,
  giteaUser,
  fallbackName,
  fallbackSubtitle,
  streak,
  streakLabel,
}: BuildProfileCardDataInput) {
  switch (primaryBackupMethod) {
    case 'github':
      if (githubUser?.login || githubUser?.name) {
        return {
          name: githubUser.name || githubUser.login || fallbackName,
          subtitle: streak > 0 ? streakLabel : '@' + (githubUser.login || githubUser.name),
          avatarUrl: githubUser.avatar_url || '',
        }
      }
      break
    case 'gitee':
      if (giteeUser?.login || giteeUser?.name) {
        return {
          name: giteeUser.name || giteeUser.login || fallbackName,
          subtitle: streak > 0 ? streakLabel : '@' + (giteeUser.login || giteeUser.name),
          avatarUrl: giteeUser.avatar_url || '',
        }
      }
      break
    case 'gitlab':
      if (gitlabUser?.username || gitlabUser?.name) {
        return {
          name: gitlabUser.name || gitlabUser.username || fallbackName,
          subtitle: streak > 0 ? streakLabel : '@' + (gitlabUser.username || gitlabUser.name),
          avatarUrl: gitlabUser.avatar_url || '',
        }
      }
      break
    case 'gitea':
      if (giteaUser?.login || giteaUser?.full_name) {
        return {
          name: giteaUser.full_name || giteaUser.login || fallbackName,
          subtitle: streak > 0 ? streakLabel : '@' + (giteaUser.login || giteaUser.full_name),
          avatarUrl: giteaUser.avatar_url || '',
        }
      }
      break
    default:
      break
  }

  return {
    name: fallbackName,
    subtitle: streak > 0 ? streakLabel : fallbackSubtitle,
    avatarUrl: '',
  }
}

export function getBackupProviderName(
  primaryBackupMethod: SyncProvider,
  cloudFolderName = 'Cloud Drive',
  selfHostedName = 'Self-hosted',
) {
  switch (primaryBackupMethod) {
    case 'github':
      return 'GitHub'
    case 'gitee':
      return 'Gitee'
    case 'gitlab':
      return 'GitLab'
    case 'gitea':
      return 'Gitea'
    case 's3':
      return 'S3'
    case 'webdav':
      return 'WebDAV'
    case 'cloudFolder':
      return cloudFolderName
    case 'selfHosted':
      return selfHostedName
    default:
      return toTitleCase(primaryBackupMethod)
  }
}

export function getModelLabel(model: string, fallback: string) {
  if (!model) return fallback

  return model
    .split(/[/:]/)
    .filter(Boolean)
    .pop() || fallback
}
