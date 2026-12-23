"use client"

import type { ReactNode } from "react"
import { toast as sonnerToast, type ExternalToast } from "sonner"

export const UNDO_TOAST_DURATION = 6000

type ToastOptions = Omit<ExternalToast, "id"> & {
  mobile?: boolean
  title?: ReactNode
  variant?: "default" | "destructive"
}

function isMobileRoute() {
  return typeof window !== "undefined" && window.location.pathname.startsWith("/mobile")
}

function showToast({ title, mobile = false, variant = "default", ...options }: ToastOptions) {
  const mobileRoute = isMobileRoute()
  const actionable = Boolean(options.action || options.cancel)
  if (!mobile && mobileRoute && variant !== "destructive" && !actionable) {
    return {
      id: "mobile-toast-suppressed",
      dismiss: () => undefined,
      update: (next: ToastOptions) => void next,
    }
  }

  const notify = variant === "destructive" ? sonnerToast.error : sonnerToast
  if (mobileRoute && options.duration === undefined) {
    if (actionable) options.duration = UNDO_TOAST_DURATION
    else if (variant === "destructive") options.duration = 5500
  }
  // Merge repeated plain errors only while the first one is still visible.
  // Undo, retry, progress updates and custom lifecycle handlers stay independent.
  const duplicate = mobileRoute && !actionable && variant === "destructive"
    && typeof title === "string" && (options.description === undefined || typeof options.description === "string")
    && !options.onDismiss && !options.onAutoClose && options.duration !== Infinity
    ? sonnerToast.getToasts().find(item => "type" in item && item.type === "error"
      && !item.action && !item.cancel && !item.onDismiss && !item.onAutoClose && !item.promise
      && item.title === title && item.description === options.description && item.duration !== Infinity)
    : undefined
  const id = duplicate?.id ?? notify(title, options)

  return {
    id,
    dismiss: () => sonnerToast.dismiss(id),
    update: (next: ToastOptions) => {
      const { title: nextTitle, variant: nextVariant = variant, ...nextOptions } = next
      const updateToast = nextVariant === "destructive" ? sonnerToast.error : sonnerToast
      updateToast(nextTitle, { ...nextOptions, id })
    },
  }
}

function useToast() {
  return {
    toast: showToast,
    dismiss: (toastId?: string | number) => sonnerToast.dismiss(toastId),
  }
}

export { useToast, showToast as toast }
