'use client'

import { CredentialDialog } from './plugin-service-controls'
import { PluginPromptHost } from './plugin-prompt-host'
import { Button } from '@/components/ui/button'
import { X } from 'lucide-react'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { PluginDeclarativeUi } from '@/components/plugins/plugin-declarative-ui'
import { dismissPluginDialog, usePluginUiStore } from '@/lib/plugins/ui-registry'
import { useTranslations } from 'next-intl'

export function PluginDialogHost() {
  const t = useTranslations('settings.plugins.ui')
  const dialog = usePluginUiStore((state) => state.dialog)
  return <><CredentialDialog /><PluginPromptHost /><Dialog key={dialog?.id ?? 'closed'} open={Boolean(dialog)} onOpenChange={(open) => { if (!open && dialog) dismissPluginDialog(dialog.id) }}>
    {dialog ? <DialogContent showCloseButton={false}>
      <DialogHeader className="pr-7"><DialogTitle>{dialog.title}</DialogTitle><DialogDescription className={dialog.description ? undefined : 'sr-only'}>{dialog.description ?? dialog.title}</DialogDescription></DialogHeader>
      <div className="min-w-0 max-h-[60vh] overflow-y-auto"><PluginDeclarativeUi scope={`${dialog.pluginId}:dialog:${dialog.id}`} document={dialog.content} /></div>
      <DialogClose asChild>
        <Button variant="ghost" size="icon-sm" className="absolute top-2 right-2" aria-label={t('close')} title={t('close')}><X aria-hidden /></Button>
      </DialogClose>
      {dialog.closeLabel ? <DialogFooter><DialogClose asChild><Button variant="outline">{dialog.closeLabel}</Button></DialogClose></DialogFooter> : null}
    </DialogContent> : null}
  </Dialog></>
}
