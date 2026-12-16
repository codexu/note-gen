'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { AlertTriangle, CheckCircle2, RefreshCw, TerminalSquare } from 'lucide-react'
import { listen } from '@tauri-apps/api/event'
import { useMcpStore } from '@/stores/mcp'
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/alert'
import { ItemGroup, Item, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import {
  Sheet,
  SheetTrigger,
  SheetHeader,
  SheetTitle,
  SheetContent,
  SheetDescription,
} from '@/components/ui/sheet'
import { Spinner } from '@/components/ui/spinner'
import { useToast } from '@/hooks/use-toast'
import { Accordion, AccordionItem, AccordionTrigger, AccordionContent } from '@/components/ui/accordion'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import {
  cancelMcpRuntimeInstall,
  inspectMcpRuntime,
  installMcpRuntime,
  type MCPInstallRecipe,
  type MCPInstallProgressEvent,
  type MCPInstallProgressStage,
  type MCPRuntimeInspection,
} from '@/lib/mcp/runtime-assistant'

type RuntimeDefinition = {
  key: string
  label: string
  command: string
}

const RUNTIMES: RuntimeDefinition[] = [
  { key: 'npx', label: 'Node.js / npx', command: 'npx' },
  { key: 'uvx', label: 'uv / uvx', command: 'uvx' },
  { key: 'bunx', label: 'Bun / bunx', command: 'bunx' },
  { key: 'python3', label: 'Python 3', command: 'python3' },
]

export function RuntimeSheet({ focus }: { focus?: string }) {
  const t = useTranslations('settings.mcp')
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button
          variant={focus ? 'outline' : 'ghost'}
          size="sm"
          title={t('runtimeEnvironment')}
          aria-label={t('runtimeEnvironment')}
        >
          <TerminalSquare data-icon="inline-start" />
          <span className={focus ? undefined : 'hidden @2xl:inline'}>{t('runtimeEnvironment')}</span>
        </Button>
      </SheetTrigger>
      <SheetContent className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-lg">
        <SheetHeader className="gap-1 border-b px-5 py-5 pr-12">
          <SheetTitle>{t('runtimeEnvironment')}</SheetTitle>
          <SheetDescription>{t('runtimeEnvironmentDesc')}</SheetDescription>
        </SheetHeader>
        <RuntimeEnvironmentCard focus={focus} />
      </SheetContent>
    </Sheet>
  )
}

function RuntimeEnvironmentCard({ focus }: { focus?: string }) {
  const t = useTranslations('settings.mcp')
  const { toast } = useToast()
  const paths = useMcpStore((state) => state.runtimePaths)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const source = (path: string) => {
    const normalized = path.toLowerCase().replaceAll('\\', '/')
    if (normalized.includes('/.nvm/')) return 'NVM'
    if (normalized.includes('/fnm/')) return 'fnm'
    if (normalized.includes('/homebrew/')) return 'Homebrew'
    if (normalized.includes('volta/')) return 'Volta'
    if (normalized.includes('/.bun/')) return 'Bun'
    return ''
  }
  const [inspections, setInspections] = useState<Record<string, MCPRuntimeInspection>>({})
  const [checkingAll, setCheckingAll] = useState(true)
  const [installingRecipeId, setInstallingRecipeId] = useState<string | null>(null)
  const [installRecipe, setInstallRecipe] = useState<MCPInstallRecipe | null>(null)
  const [installDialogOpen, setInstallDialogOpen] = useState(false)
  const [installStage, setInstallStage] = useState<MCPInstallProgressStage>('preparing')
  const [installLogs, setInstallLogs] = useState<string[]>([])
  const activeRecipeIdRef = useRef<string | null>(null)

  const inspectionEntries = useMemo(
    () => RUNTIMES.map((runtime) => ({ runtime, inspection: inspections[runtime.key] })),
    [inspections],
  )

  const hasAnyInspection = useMemo(
    () => inspectionEntries.some((entry) => Boolean(entry.inspection)),
    [inspectionEntries],
  )
  const installedCount = useMemo(
    () => inspectionEntries.filter((entry) => entry.inspection?.checks.every((check) => check.installed)).length,
    [inspectionEntries],
  )

  useEffect(() => {
    let disposed = false
    let unlisten: (() => void) | undefined

    async function bindListener() {
      unlisten = await listen<MCPInstallProgressEvent>('mcp-runtime-install', (event) => {
        const payload = event.payload
        if (!payload || payload.recipeId !== activeRecipeIdRef.current) {
          return
        }

        setInstallStage(payload.stage)
        if (payload.line) {
          const prefix = payload.stream ? `[${payload.stream}] ` : ''
          setInstallLogs((prev) => [...prev, `${prefix}${payload.line}`])
        }
      })
    }

    void bindListener().then(() => {
      if (disposed) unlisten?.()
    })

    return () => {
      disposed = true
      if (unlisten) {
        unlisten()
      }
    }
  }, [])

  const installStageLabel = useMemo(() => {
    switch (installStage) {
      case 'preparing':
        return t('runtimeInstallPreparing')
      case 'running':
        return t('runtimeInstallRunning')
      case 'completed':
        return t('runtimeInstallCompleted')
      case 'cancelled':
        return t('runtimeInstallCancelled')
      case 'failed':
        return t('runtimeInstallFailedState')
      default:
        return t('runtimeInstallPreparing')
    }
  }, [installStage, t])

  const runInspection = useCallback(async (runtime: RuntimeDefinition) => {
    const inspection = await inspectMcpRuntime(
      useMcpStore.getState().runtimePaths[runtime.command] || runtime.command,
    )
    setInspections((prev) => ({ ...prev, [runtime.key]: inspection }))
    return inspection
  }, [])

  const handleCheckAll = useCallback(async () => {
    setCheckingAll(true)
    try {
      await useMcpStore.getState().initMcpData()
      const results = await Promise.allSettled(RUNTIMES.map(runInspection))
      const failed = results.find((result) => result.status === 'rejected')
      if (failed) throw failed.reason
    } catch (error) {
      toast({
        description: `${t('runtimeCheckFailed')}: ${error}`,
        variant: 'destructive',
      })
    } finally {
      setCheckingAll(false)
    }
  }, [runInspection, toast, t])

  useEffect(() => {
    void handleCheckAll()
  }, [handleCheckAll])

  const handleInstallClick = (recipe: MCPInstallRecipe) => {
    setInstallRecipe(recipe)
    activeRecipeIdRef.current = recipe.id
    setInstallStage('preparing')
    setInstallLogs([])
    setInstallDialogOpen(true)
  }

  const handleConfirmInstall = async () => {
    if (!installRecipe) {
      return
    }

    setInstallingRecipeId(installRecipe.id)
    setInstallStage('preparing')
    setInstallLogs([])
    try {
      const result = await installMcpRuntime(installRecipe.id)
      setInstallStage(result.success ? 'completed' : 'failed')
      toast({
        description: result.success ? t('runtimeInstallSuccess') : t('runtimeInstallFailed'),
        variant: result.success ? 'default' : 'destructive',
      })

      const matchedRuntime = RUNTIMES.find((runtime) => {
        const inspection = inspections[runtime.key]
        return inspection?.installRecipe?.id === installRecipe.id
      })
      if (matchedRuntime) {
        await runInspection(matchedRuntime)
      }
    } catch (error) {
      setInstallStage('failed')
      setInstallLogs((prev) => [...prev, String(error)])
      toast({
        description: `${t('runtimeInstallFailed')}: ${error}`,
        variant: 'destructive',
      })
    } finally {
      setInstallingRecipeId(null)
    }
  }

  const handleInstallDialogOpenChange = (open: boolean) => {
    if (installingRecipeId) {
      return
    }

    setInstallDialogOpen(open)
    if (!open) {
      activeRecipeIdRef.current = null
    }
  }

  const handleCancelInstall = async () => {
    if (!installRecipe) {
      return
    }

    try {
      const result = await cancelMcpRuntimeInstall(installRecipe.id)
      if (result.cancelled) {
        setInstallStage('cancelled')
        setInstallLogs((prev) => [...prev, t('runtimeInstallCancelledByUser')])
      }
    } catch (error) {
      setInstallLogs((prev) => [...prev, `${t('runtimeInstallCancelFailed')}: ${error}`])
      toast({
        description: `${t('runtimeInstallCancelFailed')}: ${error}`,
        variant: 'destructive',
      })
    } finally {
      setInstallingRecipeId(null)
    }
  }

  return (
    <>
      <div className="flex items-center justify-between gap-3 px-5 py-3">
        <span className="text-sm text-muted-foreground" aria-live="polite">
          {hasAnyInspection && t('runtimeInstalledSummary', { installed: installedCount, total: RUNTIMES.length })}
        </span>
        <Button size="sm" variant="outline" onClick={handleCheckAll} disabled={checkingAll}>
          {checkingAll ? <Spinner /> : <RefreshCw />}
          {t('recheckEnvironment')}
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6">
        <Accordion type="multiple" defaultValue={focus ? [focus] : []}>
          {inspectionEntries.map(({ runtime, inspection }) => {
            const isInstalled = inspection?.checks.every((check) => check.installed)
            const primary = inspection?.checks.find((c) => c.command === runtime.command) ?? inspection?.checks[0]
            return (
              <AccordionItem key={runtime.key} value={runtime.key}>
                <AccordionTrigger className="items-center gap-3 py-4">
                  <span className="flex min-w-0 flex-1 flex-col gap-1">
                    <span>{runtime.label}</span>
                    {primary?.resolvedPath && (
                      <span className="truncate text-xs font-normal text-muted-foreground">
                        {[primary.version, source(primary.resolvedPath), primary.resolvedPath]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    )}
                  </span>
                  {inspection ? (
                    <Badge variant={isInstalled ? 'secondary' : 'outline'}>
                      {isInstalled
                        ? t('runtimeInstalled')
                        : inspection.checks.some((c) => c.error)
                          ? t('broken')
                          : t('runtimeMissing')}
                    </Badge>
                  ) : checkingAll ? (
                    <Spinner />
                  ) : (
                    t('runtimeNotChecked')
                  )}
                </AccordionTrigger>
                <AccordionContent className="flex flex-col gap-3 pb-5">
                  <div className="flex gap-2">
                    <Input
                      aria-label={runtime.label + ' · ' + t('runtimePath')}
                      list={'paths-' + runtime.key}
                      placeholder={t('runtimePath')}
                      value={drafts[runtime.key] ?? paths[runtime.command] ?? ''}
                      onChange={(e) => setDrafts({ ...drafts, [runtime.key]: e.target.value })}
                    />
                    <datalist id={'paths-' + runtime.key}>
                      {inspection?.candidates.map((path) => (
                        <option key={path} value={path} />
                      ))}
                    </datalist>
                    <Button
                      variant="outline"
                      disabled={checkingAll}
                      onClick={async () => {
                        const path = (drafts[runtime.key] ?? paths[runtime.command] ?? '').trim()
                        try {
                          if (path && !/^(?:\/|[A-Za-z]:[\\/])/.test(path)) throw new Error(t('runtimePath'))
                          await useMcpStore.getState().setRuntimePath(runtime.command, path)
                          await runInspection(runtime)
                        } catch (error) {
                          toast({ description: String(error), variant: 'destructive' })
                        }
                      }}
                    >
                      {t('save')}
                    </Button>
                  </div>
                  {inspection ? (
                    <div className="flex flex-col gap-2">
                      <ItemGroup>
                        {inspection.checks.map((check) => (
                          <Item variant="muted" size="xs" key={check.command}>
                            <ItemContent className="min-w-0">
                              <ItemTitle className="max-w-full flex-wrap">
                                <span className="truncate">
                                  {check.command} {check.version}
                                </span>
                                <Badge variant={check.installed ? 'success' : 'destructive'}>
                                  {check.installed
                                    ? t('runtimeInstalled')
                                    : check.version
                                      ? t('incompatible')
                                      : check.error
                                        ? t('broken')
                                        : t('runtimeMissing')}
                                </Badge>
                              </ItemTitle>
                              {check.resolvedPath && (
                                <ItemDescription className="line-clamp-none break-all">
                                  {check.resolvedPath} {source(check.resolvedPath)}
                                </ItemDescription>
                              )}
                              {check.error && (
                                <ItemDescription className="line-clamp-none break-all">
                                  {check.error}
                                </ItemDescription>
                              )}
                            </ItemContent>
                          </Item>
                        ))}
                      </ItemGroup>
                      {!isInstalled && inspection.installRecipe ? (
                        <Alert variant={inspection.installRecipe.manualOnly ? 'warning' : 'default'}>
                          {inspection.installRecipe.manualOnly ? <AlertTriangle /> : <CheckCircle2 />}
                          <AlertTitle>{inspection.installRecipe.title}</AlertTitle>
                          <AlertDescription className="min-w-0 gap-2">
                            <p>{t('runtimeCurrentUserScope')}</p>
                            <pre className="whitespace-pre-wrap break-all rounded-md bg-muted p-2 text-xs">
                              {inspection.installRecipe.commandPreview}
                            </pre>
                            {inspection.installRecipe.postInstallHint ? (
                              <p className="text-xs text-muted-foreground">
                                {inspection.installRecipe.postInstallHint}
                              </p>
                            ) : null}
                            {inspection.installRecipe.manualOnly ? (
                              <p className="text-xs text-muted-foreground">{t('runtimeManualOnly')}</p>
                            ) : (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => handleInstallClick(inspection.installRecipe!)}
                                disabled={installingRecipeId === inspection.installRecipe.id}
                              >
                                {installingRecipeId === inspection.installRecipe.id ? (
                                  <Spinner data-icon="inline-start" />
                                ) : null}
                                {t('installRuntime')}
                              </Button>
                            )}
                          </AlertDescription>
                        </Alert>
                      ) : null}
                    </div>
                  ) : null}
                </AccordionContent>
              </AccordionItem>
            )
          })}
        </Accordion>
      </div>

      <AlertDialog open={installDialogOpen} onOpenChange={handleInstallDialogOpenChange}>
        <AlertDialogContent className="max-h-[88dvh] overflow-y-auto">
          <AlertDialogHeader>
            <AlertDialogTitle>{t('runtimeInstallTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('runtimeInstallDesc')}</AlertDialogDescription>
          </AlertDialogHeader>
          {installRecipe ? (
            <div className="flex flex-col gap-3">
              <div className="flex items-center gap-2">
                <Badge
                  variant={
                    installStage === 'failed'
                      ? 'destructive'
                      : installStage === 'completed'
                        ? 'secondary'
                        : 'outline'
                  }
                >
                  {installStageLabel}
                </Badge>
                {installingRecipeId === installRecipe.id ? <Spinner /> : null}
              </div>
              <pre className="whitespace-pre-wrap break-all rounded-md bg-muted p-3 text-xs">
                {installRecipe.commandPreview}
              </pre>
              {installRecipe.postInstallHint ? (
                <p className="text-xs text-muted-foreground">{installRecipe.postInstallHint}</p>
              ) : null}
              <div className="rounded-md border bg-muted/30 p-3">
                <p className="mb-2 text-xs font-medium text-muted-foreground">{t('runtimeInstallLogs')}</p>
                <div className="max-h-56 overflow-y-auto rounded bg-background p-3 font-mono text-xs">
                  {installLogs.length > 0 ? (
                    <pre className="whitespace-pre-wrap break-all">{installLogs.join('\n')}</pre>
                  ) : (
                    <p className="text-muted-foreground">{t('runtimeInstallWaitingLogs')}</p>
                  )}
                </div>
              </div>
            </div>
          ) : null}
          <AlertDialogFooter>
            {installingRecipeId === installRecipe?.id ? (
              <Button variant="outline" onClick={handleCancelInstall}>
                {t('runtimeInstallCancel')}
              </Button>
            ) : (
              <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
            )}
            {installingRecipeId === installRecipe?.id ? (
              <Button disabled>
                <Spinner data-icon="inline-start" />
                {installStageLabel}
              </Button>
            ) : installStage === 'completed' || installStage === 'failed' ? (
              <Button onClick={() => handleInstallDialogOpenChange(false)}>{t('runtimeInstallClose')}</Button>
            ) : (
              <Button onClick={handleConfirmInstall}>{t('installRuntime')}</Button>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
