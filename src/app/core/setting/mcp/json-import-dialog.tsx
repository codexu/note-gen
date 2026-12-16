'use client'

import { useState } from 'react'
import { useTranslations } from 'next-intl'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from '@/components/ui/dialog'
import {
  Drawer,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  DrawerDescription,
} from '@/components/ui/drawer'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Field, FieldLabel, FieldDescription, FieldError } from '@/components/ui/field'
import { Spinner } from '@/components/ui/spinner'
import { useMcpStore } from '@/stores/mcp'
import { parseServers } from '@/lib/mcp/config'
import { useToast } from '@/hooks/use-toast'
import { useIsMobile } from '@/hooks/use-mobile'
import { isMobileDevice as checkIsMobileDevice } from '@/lib/check'

interface JsonImportDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function JsonImportDialog({ open, onOpenChange }: JsonImportDialogProps) {
  const mobileDevice = checkIsMobileDevice()
  const isMobile = useIsMobile() || mobileDevice
  const t = useTranslations('settings.mcp')
  const { toast } = useToast()
  const { addServers, servers } = useMcpStore()

  const [jsonText, setJsonText] = useState('')
  const [error, setError] = useState('')
  const [importing, setImporting] = useState(false)

  const [preview, setPreview] = useState('')
  const handleImport = async () => {
    setImporting(true)
    try {
      const configs = parseServers(jsonText, checkIsMobileDevice())
      const names = new Set(servers.map((s) => s.name))
      for (const config of configs) {
        if (names.has(config.name)) throw new Error(t('duplicateName', { name: config.name }))
        names.add(config.name)
      }
      if (!preview) {
        setPreview(
          configs
            .map((c) => [c.name, c.url ?? JSON.stringify([c.command, ...(c.args ?? [])])].join(' · '))
            .join('\n'),
        )
        return
      }
      await addServers(configs)
      toast({ description: t('jsonImportSuccess', { count: configs.length }) })
      handleCancel()
    } catch (e) {
      setError(String(e))
    } finally {
      setImporting(false)
    }
  }

  const handleCancel = () => {
    setPreview('')
    setJsonText('')
    setError('')
    onOpenChange(false)
  }

  const handleOpenChange = (newOpen: boolean) => {
    if (!newOpen) {
      setPreview('')
      setJsonText('')
      setError('')
    }
    onOpenChange(newOpen)
  }

  const content = (
    <div className="min-h-0 overflow-y-auto px-5 py-4">
      {preview ? (
        <pre className="rounded-lg bg-muted p-4 text-xs leading-6 whitespace-pre-wrap break-all">{preview}</pre>
      ) : (
        <Field data-invalid={!!error}>
          <FieldLabel htmlFor="json-input">{t('jsonInput')}</FieldLabel>
          <Textarea
            id="json-input"
            value={jsonText}
            aria-invalid={!!error}
            onChange={(e) => {
              setJsonText(e.target.value)
              setError('')
            }}
            placeholder={JSON.stringify(
              {
                mcpServers: mobileDevice
                  ? { example: { url: 'https://example.com/mcp' } }
                  : { fetch: { command: 'uvx', args: ['mcp-server-fetch'] } },
              },
              null,
              2,
            )}
            rows={10}
            maxRows={18}
            spellCheck={false}
            className="font-mono text-sm"
          />
          <FieldDescription>{t('jsonInputHelp')}</FieldDescription>
        </Field>
      )}
      {error && <FieldError className="mt-2 break-all">{error}</FieldError>}
    </div>
  )
  const actions = (
    <>
      <Button
        variant="outline"
        disabled={importing}
        onClick={() => {
          if (preview) {
            setPreview('')
            setError('')
          } else handleCancel()
        }}
      >
        {preview ? t('revise') : t('cancel')}
      </Button>
      <Button onClick={handleImport} disabled={importing || !jsonText.trim()}>
        {importing && <Spinner />}
        {preview ? t('import') : t('previewImport')}
      </Button>
    </>
  )
  const title = preview ? t('previewImport') : t('jsonImportTitle')
  if (isMobile)
    return (
      <Drawer open={open} onOpenChange={handleOpenChange}>
        <DrawerContent className="max-h-[88dvh]">
          <DrawerHeader>
            <DrawerTitle>{title}</DrawerTitle>
            <DrawerDescription>{t('jsonImportDesc')}</DrawerDescription>
          </DrawerHeader>
          {content}
          <DrawerFooter className="flex-row justify-end border-t">{actions}</DrawerFooter>
        </DrawerContent>
      </Drawer>
    )

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="flex max-h-[88dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-xl">
        <DialogHeader className="border-b p-5 pr-12">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{t('jsonImportDesc')}</DialogDescription>
        </DialogHeader>
        {content}
        <DialogFooter className="m-0 shrink-0">{actions}</DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
