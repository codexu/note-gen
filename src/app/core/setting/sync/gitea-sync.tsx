'use client'

import { Globe, Server } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useEffect, useState } from 'react'

import { SyncHint } from './components/sync-hint'
import { TokenInputControl } from './components/token-input-control'
import { ResponsiveSelect } from '@/components/responsive-select'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { GiteaInstanceType } from '@/lib/sync/gitea.types'
import { getGiteaEndpoint } from '@/lib/sync/gitea-connection'
import { toast } from '@/hooks/use-toast'
import useSettingStore from '@/stores/setting'

export function GiteaSync() {
  const t = useTranslations()
  const {
    giteaInstanceType,
    setGiteaInstanceType,
    giteaCustomUrl,
    setGiteaCustomUrl,
    giteaAccessToken,
    giteaRepositoryScope,
    setGiteaAccessToken,
    refreshGiteaConnection,
  } = useSettingStore()
  const [tokenVisible, setTokenVisible] = useState(false)
  const [urlDraft, setUrlDraft] = useState<string>()
  const [savingEndpoint, setSavingEndpoint] = useState(false)
  const [tokenDraft, setTokenDraft] = useState<{ endpoint: string; repositoryScope: string; value: string } | null>(null)
  const endpoint = getGiteaEndpoint({ instanceType: giteaInstanceType, customUrl: giteaCustomUrl })
  const tokenDisabled = !endpoint || urlDraft !== undefined || savingEndpoint
  const tokenValue = tokenDraft && tokenDraft.endpoint === endpoint && tokenDraft.repositoryScope === giteaRepositoryScope
    ? tokenDraft.value : giteaAccessToken

  useEffect(() => {
    void refreshGiteaConnection().catch(() => {
      toast({ title: t('settings.sync.repositoryCheck.error'), variant: 'destructive' })
    })
  }, [refreshGiteaConnection, t])

  function handleTokenChange(event: React.ChangeEvent<HTMLInputElement>) {
    if (!endpoint || tokenDisabled) return
    const draft = { endpoint, repositoryScope: giteaRepositoryScope, value: event.target.value }
    setTokenDraft(draft)
    void setGiteaAccessToken(draft.value, endpoint, draft.repositoryScope).catch(() => {
      toast({ title: t('settings.sync.tokenSaveFailed'), variant: 'destructive' })
    }).finally(() => setTokenDraft(current => current === draft ? null : current))
  }

  async function saveEndpoint(save: () => Promise<void>) {
    setSavingEndpoint(true)
    try {
      await save()
      setUrlDraft(undefined)
    } catch {
      toast({ title: t('settings.sync.repositoryCheck.error'), variant: 'destructive' })
    } finally {
      setSavingEndpoint(false)
    }
  }

  return (
    <div className="space-y-4">
      <FieldGroup>
        <Field>
          <div className="flex items-center gap-1">
            <FieldLabel>{t('settings.sync.giteaInstanceType')}</FieldLabel>
            <SyncHint text={t('settings.sync.giteaInstanceTypeDesc')} />
          </div>
          <ResponsiveSelect
            title={t('settings.sync.giteaInstanceType')}
            value={giteaInstanceType}
            onValueChange={(value) => void saveEndpoint(() => setGiteaInstanceType(value as GiteaInstanceType))}
            disabled={savingEndpoint}
            placeholder={t('settings.sync.giteaInstanceTypePlaceholder')}
            options={[
              { value: GiteaInstanceType.OFFICIAL, label: <span className="flex items-center gap-2"><Globe />Gitea.com</span> },
              { value: GiteaInstanceType.SELF_HOSTED, label: <span className="flex items-center gap-2"><Server />{t('settings.sync.giteaInstanceTypeOptions.selfHosted')}</span> },
            ]}
          />
        </Field>

        {giteaInstanceType === GiteaInstanceType.SELF_HOSTED ? (
          <Field>
            <div className="flex items-center gap-1">
              <FieldLabel>Gitea URL</FieldLabel>
              <SyncHint text={t('settings.sync.giteaInstanceTypeOptions.selfHostedDesc')} />
            </div>
            <Input
              value={urlDraft ?? giteaCustomUrl}
              onChange={(event) => setUrlDraft(event.target.value)}
              onBlur={() => {
                if (urlDraft !== undefined) void saveEndpoint(() => setGiteaCustomUrl(urlDraft))
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  event.currentTarget.blur()
                }
              }}
              placeholder="https://gitea.example.com"
              inputMode="url"
              disabled={savingEndpoint}
            />
          </Field>
        ) : null}

        <Field>
          <TokenInputControl
            label="Gitea Access Token"
            hint={t('settings.sync.services.tokenHint', { name: 'Gitea' })}
            value={tokenValue}
            saving={tokenValue !== giteaAccessToken}
            onChange={handleTokenChange}
            visible={tokenVisible}
            onVisibleChange={setTokenVisible}
            tokenUrl={tokenDisabled ? '#' : `${endpoint}/user/settings/applications`}
            disabled={tokenDisabled}
            placeholder={t('settings.sync.enterToken')}
          />
        </Field>
      </FieldGroup>
    </div>
  )
}
