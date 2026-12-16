'use client'

import { useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import { Blocks } from 'lucide-react'
import { SettingType } from '../components/setting-base'
import { ServerList } from './server-list'
import { RuntimeSheet } from './runtime-environment-card'
import { McpDiagnostics } from './server-controls'
import { LocalMcpServer } from './local-mcp-server'
import { Marketplace } from './marketplace'
import { Badge } from '@/components/ui/badge'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useMcpStore } from '@/stores/mcp'
import { isMobileDevice } from '@/lib/check'

export default function McpSettingPage() {
  const t = useTranslations('settings.mcp')
  const init = useMcpStore((state) => state.initMcpData)
  const count = useMcpStore((state) => state.servers.length)
  const [tab, setTab] = useState('servers')
  useEffect(() => {
    void init()
  }, [init])

  return (
    <SettingType id="mcp" title={t('title')} desc={t('desc')} icon={<Blocks />}>
      {isMobileDevice() ? (
        <ServerList mobile />
      ) : (
        <Tabs value={tab} onValueChange={setTab} className="@container min-w-0 gap-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <TabsList
              aria-label={t('title')}
              className="max-w-full shrink-0 flex-wrap data-[orientation=horizontal]:h-auto"
            >
              <TabsTrigger value="servers" className="h-auto min-h-6 flex-auto">
                {t('myServers')}
                <Badge variant="secondary">{count}</Badge>
              </TabsTrigger>
              <TabsTrigger value="market" className="h-auto min-h-6 flex-auto">
                {t('market')}
              </TabsTrigger>
              <TabsTrigger value="access" className="h-auto min-h-6 flex-auto">
                {t('accessTab')}
              </TabsTrigger>
            </TabsList>
            <div className="ml-auto flex shrink-0 items-center gap-1">
              <RuntimeSheet />
              <McpDiagnostics />
            </div>
          </div>
          <TabsContent value="servers">
            <ServerList onBrowse={() => setTab('market')} />
          </TabsContent>
          <TabsContent value="market">
            <Marketplace />
          </TabsContent>
          <TabsContent value="access">
            <LocalMcpServer />
          </TabsContent>
        </Tabs>
      )}
    </SettingType>
  )
}
