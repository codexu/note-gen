"use client"
 
import { usePathname } from "next/navigation"
import * as React from "react"
import { ThemeProvider as NextThemesProvider } from "next-themes"
 
export function ThemeProvider({
  children,
  ...props
}: React.ComponentProps<typeof NextThemesProvider>) {
  // The print window supplies its own document styles and color scheme.
  if (usePathname() === '/print') return children

  return <NextThemesProvider {...props}>{children}</NextThemesProvider>
}
