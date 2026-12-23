'use client'
import { usePathname } from "next/navigation"
import { useTranslations } from "next-intl"
import { Toaster } from "@/components/ui/sonner"
import { Fragment, Suspense, useCallback, useEffect, useState } from "react";
import dynamic from "next/dynamic";
import emitter from "@/lib/emitter";
import type { WikiRelatedFilesRequest } from "@/components/wiki/wiki-related-files";
import { NextIntlProvider } from "@/components/providers/NextIntlProvider";
import { ThemeProvider } from "@/components/theme-provider";
import { getSyncPushQueue } from "@/lib/sync/sync-push-queue";
import { ConsoleFilter } from "@/components/console-filter";
import { TooltipProvider } from "@/components/ui/tooltip";
import { DeveloperModeController } from "@/components/developer-mode-controller";
import { CustomCssController } from "@/components/custom-css-controller"
import { AppLockGate } from "@/components/app-lock-gate";
import { AppLaunchProvider } from "@/components/app-launch";

const WikiRelatedFiles = dynamic(() => import("@/components/wiki/wiki-related-files"))

function AppRuntime({ children }: { children: React.ReactNode }) {
  const [relatedFiles, setRelatedFiles] = useState<WikiRelatedFilesRequest | null>(null)
  const dismiss = useCallback(() => {
    setRelatedFiles(current => current === relatedFiles ? null : current)
  }, [relatedFiles])
  useEffect(() => {
    if (['/editor-window', '/quick-record', '/print', '/screenshot'].some(path => window.location.pathname.startsWith(path))) return
    getSyncPushQueue()
    emitter.on('wiki-show-related-files', setRelatedFiles)
    return () => { emitter.off('wiki-show-related-files', setRelatedFiles) }
  }, [])
  return (
    <>
      <Fragment key="route">{children}</Fragment>
      {relatedFiles && <WikiRelatedFiles key={relatedFiles.key} request={relatedFiles} dismiss={dismiss} />}
    </>
  )
}

function AppToaster() {
  const mobile = usePathname()?.startsWith('/mobile')
  const common = useTranslations('common')
  if (!mobile) return <Toaster closeButton richColors position="top-center" />
  return (
    <Toaster
      closeButton richColors position="top-center"
      visibleToasts={2} gap={8} duration={3500}
      swipeDirections={['top', 'left', 'right']}
      customAriaLabel={common('notifications')}
      toastOptions={{ closeButtonAriaLabel: common('close'), classNames: { toast: 'cn-toast' } }}
    />
  )
}

export function ClientProviders({ children }: { children: React.ReactNode }) {
  return (
    <>
      <ConsoleFilter />
      <DeveloperModeController />
      <CustomCssController />
      <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
        <AppLaunchProvider>
          <Suspense>
            <TooltipProvider>
              <NextIntlProvider>
                <AppLockGate>
                  <AppRuntime>{children}</AppRuntime>
                </AppLockGate>
                <AppToaster />
              </NextIntlProvider>
            </TooltipProvider>
          </Suspense>
        </AppLaunchProvider>
      </ThemeProvider>
    </>
  )
}
