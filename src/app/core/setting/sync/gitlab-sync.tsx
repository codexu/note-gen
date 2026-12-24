'use client'

import { Store } from '@tauri-apps/plugin-store'
import { Globe, Server } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useEffect, useState } from 'react'

import { SyncHint } from './components/sync-hint'
import { TokenInputControl } from './components/token-input-control'
import { ResponsiveSelect } from '@/components/responsive-select'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { GITLAB_INSTANCES, GitlabInstanceType } from '@/lib/sync/gitlab.types'
import useSettingStore from '@/stores/setting'

export function GitlabSync() {
  const t = useTranslations()
  const {
    gitlabInstanceType,
    setGitlabInstanceType,
    gitlabCustomUrl,
    setGitlabCustomUrl,
    gitlabAccessToken,
    setGitlabAccessToken,
  } = useSettingStore()
  const [tokenVisible, setTokenVisible] = useState(false)

  async function handleTokenChange(event: React.ChangeEvent<HTMLInputElement>) {
    const value = event.target.value
    setGitlabAccessToken(value)
    const store = await Store.load('store.json')
    await store.set('gitlabAccessToken', value)
    await store.save()
  }

  function getTokenCreateUrl() {
    const query = '?name=NoteGen&description=NoteGen+sync&scopes=api'
    if (gitlabInstanceType === GitlabInstanceType.SELF_HOSTED) {
      const baseUrl = gitlabCustomUrl.replace(/\/+$/, '')
      return baseUrl ? `${baseUrl}/-/user_settings/personal_access_tokens${query}` : '#'
    }
    return `${GITLAB_INSTANCES[gitlabInstanceType].baseUrl}/-/user_settings/personal_access_tokens${query}`
  }

  useEffect(() => {
    async function init() {
      const store = await Store.load('store.json')
      const instanceType = await store.get<GitlabInstanceType>('gitlabInstanceType')
      const customUrl = await store.get<string>('gitlabCustomUrl')
      const token = await store.get<string>('gitlabAccessToken')

      if (instanceType) await setGitlabInstanceType(instanceType)
      if (customUrl) await setGitlabCustomUrl(customUrl)
      setGitlabAccessToken(token || '')
    }

    void init()
  }, [setGitlabAccessToken, setGitlabCustomUrl, setGitlabInstanceType])

  return (
    <div className="space-y-4">
      <FieldGroup>
        <Field>
          <div className="flex items-center gap-1">
            <FieldLabel>{t('settings.sync.gitlabInstanceType')}</FieldLabel>
            <SyncHint text={t('settings.sync.gitlabInstanceTypeDesc')} />
          </div>
          <ResponsiveSelect
            title={t('settings.sync.gitlabInstanceType')}
            value={gitlabInstanceType}
            onValueChange={(value) => void setGitlabInstanceType(value as GitlabInstanceType)}
            placeholder={t('settings.sync.gitlabInstanceTypePlaceholder')}
            options={[
              { value: GitlabInstanceType.OFFICIAL, label: <span className="flex items-center gap-2"><Globe />GitLab.com</span> },
              { value: GitlabInstanceType.JIHULAB, label: <span className="flex items-center gap-2"><Globe />极狐</span> },
              { value: GitlabInstanceType.SELF_HOSTED, label: <span className="flex items-center gap-2"><Server />{t('settings.sync.gitlabInstanceTypeOptions.selfHosted')}</span> },
            ]}
          />
        </Field>

        {gitlabInstanceType === GitlabInstanceType.SELF_HOSTED ? (
          <Field>
            <div className="flex items-center gap-1">
              <FieldLabel>GitLab URL</FieldLabel>
              <SyncHint text={t('settings.sync.gitlabInstanceTypeOptions.selfHostedDesc')} />
            </div>
            <Input
              value={gitlabCustomUrl}
              onChange={(event) => void setGitlabCustomUrl(event.target.value)}
              placeholder="https://gitlab.example.com"
              type="url"
            />
          </Field>
        ) : null}

        <Field>
          <TokenInputControl
            label="GitLab Access Token"
            hint={t('settings.sync.services.tokenHint', { name: 'GitLab' })}
            value={gitlabAccessToken}
            onChange={handleTokenChange}
            visible={tokenVisible}
            onVisibleChange={setTokenVisible}
            tokenUrl={getTokenCreateUrl()}
            placeholder={t('settings.sync.enterToken')}
          />
        </Field>
      </FieldGroup>
    </div>
  )
}
