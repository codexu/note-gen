"use client"

import * as React from "react"
import { Drawer as DrawerPrimitive } from "vaul"

import { useIsMobileApp } from "@/hooks/use-mobile"
import { keepLayerForToast } from "./mobile-toast-interaction"
import { cn } from "@/lib/utils"

const InsideDrawer = React.createContext(false)

function Drawer({
  nested,
  noBodyStyles,
  repositionInputs,
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.Root>) {
  const mobileApp = useIsMobileApp()
  const insideDrawer = React.useContext(InsideDrawer)
  return (
    <DrawerPrimitive.Root
      data-slot="drawer"
      nested={nested ?? (mobileApp && insideDrawer)}
      noBodyStyles={noBodyStyles ?? mobileApp}
      repositionInputs={repositionInputs ?? !mobileApp}
      {...props}
    />
  )
}

function DrawerTrigger({
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.Trigger>) {
  return <DrawerPrimitive.Trigger data-slot="drawer-trigger" {...props} />
}

function DrawerPortal({
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.Portal>) {
  return <DrawerPrimitive.Portal data-slot="drawer-portal" {...props} />
}

function DrawerClose({
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.Close>) {
  return <DrawerPrimitive.Close data-slot="drawer-close" {...props} />
}

function DrawerOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.Overlay>) {
  return (
    <DrawerPrimitive.Overlay
      data-slot="drawer-overlay"
      className={cn(
        "fixed inset-0 z-50 bg-black/10 supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
        className
      )}
      {...props}
    />
  )
}

function DrawerContent({
  className,
  children,
  onOpenAutoFocus,
  onPointerDownCapture,
  onPointerDownOutside,
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.Content>) {
  const mobileApp = useIsMobileApp()
  return (
    <DrawerPortal data-slot="drawer-portal">
      <DrawerOverlay />
      <DrawerPrimitive.Content
        data-slot="drawer-content"
        onPointerDownOutside={keepLayerForToast(onPointerDownOutside)}
        onOpenAutoFocus={event => {
          onOpenAutoFocus?.(event)
          const surface = event.currentTarget
          if (!mobileApp || event.defaultPrevented || !(surface instanceof HTMLElement)) return
          // Vaul suppresses Radix autofocus. Leave the previous editor without
          // opening the keyboard for a menu or a picker.
          if (!surface.contains(document.activeElement)) surface.focus({ preventScroll: true })
        }}
        onPointerDownCapture={event => {
          onPointerDownCapture?.(event)
          if (!mobileApp || !(event.target instanceof Element) || !event.currentTarget.contains(event.target)) return
          const control = event.target.closest('input, textarea, select, [contenteditable="true"], [role="slider"], [role="switch"]')
          control?.setAttribute("data-vaul-no-drag", "")
        }}
        className={cn(
          "group/drawer-content fixed z-50 flex h-auto flex-col overflow-hidden bg-popover text-sm text-popover-foreground data-[vaul-drawer-direction=bottom]:inset-x-0 data-[vaul-drawer-direction=bottom]:bottom-0 data-[vaul-drawer-direction=bottom]:mt-24 data-[vaul-drawer-direction=bottom]:max-h-[min(80vh,var(--mobile-viewport-height,100dvh))] data-[vaul-drawer-direction=bottom]:rounded-t-xl data-[vaul-drawer-direction=bottom]:border-t data-[vaul-drawer-direction=left]:inset-y-0 data-[vaul-drawer-direction=left]:left-0 data-[vaul-drawer-direction=left]:w-3/4 data-[vaul-drawer-direction=left]:rounded-r-xl data-[vaul-drawer-direction=left]:border-r data-[vaul-drawer-direction=right]:inset-y-0 data-[vaul-drawer-direction=right]:right-0 data-[vaul-drawer-direction=right]:w-3/4 data-[vaul-drawer-direction=right]:rounded-l-xl data-[vaul-drawer-direction=right]:border-l data-[vaul-drawer-direction=top]:inset-x-0 data-[vaul-drawer-direction=top]:top-0 data-[vaul-drawer-direction=top]:mb-24 data-[vaul-drawer-direction=top]:max-h-[min(80vh,var(--mobile-viewport-height,100dvh))] data-[vaul-drawer-direction=top]:rounded-b-xl data-[vaul-drawer-direction=top]:border-b data-[vaul-drawer-direction=left]:sm:max-w-sm data-[vaul-drawer-direction=right]:sm:max-w-sm",
          className
        )}
        {...props}
      >
        <div data-slot="drawer-grip" aria-hidden="true" className="mx-auto mt-4 hidden h-1 w-[100px] shrink-0 rounded-full bg-muted group-data-[vaul-drawer-direction=bottom]/drawer-content:block" />
        <div
          data-slot="drawer-scroll-area"
          className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain"
        >
          <InsideDrawer.Provider value>{children}</InsideDrawer.Provider>
        </div>
      </DrawerPrimitive.Content>
    </DrawerPortal>
  )
}

function DrawerHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="drawer-header"
      className={cn(
        "sticky top-0 z-10 flex shrink-0 flex-col gap-0.5 bg-popover/95 p-4 backdrop-blur group-data-[vaul-drawer-direction=bottom]/drawer-content:text-center group-data-[vaul-drawer-direction=top]/drawer-content:text-center md:gap-0.5 md:text-left",
        className
      )}
      {...props}
    />
  )
}

function DrawerFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="drawer-footer"
      className={cn("sticky bottom-0 z-10 mt-auto flex shrink-0 flex-col gap-2 bg-popover/95 p-4 backdrop-blur", className)}
      {...props}
    />
  )
}

function DrawerTitle({
  className,
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.Title>) {
  return (
    <DrawerPrimitive.Title
      data-slot="drawer-title"
      className={cn(
        "font-heading text-base font-medium text-foreground",
        className
      )}
      {...props}
    />
  )
}

function DrawerDescription({
  className,
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.Description>) {
  return (
    <DrawerPrimitive.Description
      data-slot="drawer-description"
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  )
}

export {
  Drawer,
  DrawerPortal,
  DrawerOverlay,
  DrawerTrigger,
  DrawerClose,
  DrawerContent,
  DrawerHeader,
  DrawerFooter,
  DrawerTitle,
  DrawerDescription,
}
