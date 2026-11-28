'use client'
import { Toaster } from "@/components/ui/sonner"
import "./globals.css";
// Fork：預設視覺（色票、字型細節），要排在 globals.css 之後
import "./fork-theme.css";
import 'react-photo-view/dist/react-photo-view.css';
import { Fragment, Suspense, useCallback, useEffect, useState } from "react";
import dynamic from "next/dynamic";
import emitter from "@/lib/emitter";
import type { WikiRelatedFilesRequest } from "@/components/wiki/wiki-related-files";
import { NextIntlProvider } from "@/components/providers/NextIntlProvider";
import Script from "next/script";
import { getSyncPushQueue } from "@/lib/sync/sync-push-queue";
import { ConsoleFilter } from "@/components/console-filter";
import { TooltipProvider } from "@/components/ui/tooltip";
import { DeveloperModeController } from "@/components/developer-mode-controller";
import { AppLockGate } from "@/components/app-lock-gate";
import { CustomCssController } from "@/components/custom-css-controller";
import { UiModeSync } from '@/components/fork/ui-mode'
import { UI_MODE_BOOT_SCRIPT } from '@/lib/fork-ui'
// Fork（almanac ALMNC-72）：撤回成立領域提案時的詢問（全 App 一個）。
import { DomainUndoAskHost } from '@/components/ops/domain-undo-dialog'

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

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <>
      <html lang="en" data-ui="v3" suppressHydrationWarning>
        <head>
          {/* 移动端视口设置 */}
          <meta
            name="viewport"
            content="width=device-width, initial-scale=1.0, maximum-scale=1.0, minimum-scale=1.0, user-scalable=no, viewport-fit=cover"
          />
          <meta name="mobile-web-app-capable" content="yes" />
          <meta name="apple-mobile-web-app-capable" content="yes" />
          <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
          {/* Define isSpace function globally to fix markdown-it issues with Next.js + Turbopack
          https://github.com/markdown-it/markdown-it/issues/1082#issuecomment-2749656365 */}
          {/* Fork（almanac ALMNC-7）：首屏前套用新舊介面開關 */}
          <Script id="almanac-ui-mode" strategy="beforeInteractive">{UI_MODE_BOOT_SCRIPT}</Script>
          <Script id="markdown-it-fix" strategy="beforeInteractive">
            {`
              if (typeof window !== 'undefined' && typeof window.isSpace === 'undefined') {
                window.isSpace = function(code) {
                  return code === 0x20 || code === 0x09 || code === 0x0A || code === 0x0B || code === 0x0C || code === 0x0D;
                };
              }
            `}
          </Script>
        </head>
        <body suppressHydrationWarning>
          <ConsoleFilter />
          <DeveloperModeController />
          <CustomCssController />
          <UiModeSync />
          <Suspense>
            <TooltipProvider>
              <NextIntlProvider>
                <AppLockGate>
                  <AppRuntime>{children}</AppRuntime>
                  <DomainUndoAskHost />
                </AppLockGate>
              </NextIntlProvider>
            </TooltipProvider>
          </Suspense>
          <Toaster closeButton richColors position="top-center" />
        </body>
      </html>
    </>
  );
}
