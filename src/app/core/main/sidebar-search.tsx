'use client'

import { WorkspaceSearch } from '@/components/workspace-search'

export function SidebarSearch({ children }: { children: React.ReactNode }) {
  return <WorkspaceSearch>{children}</WorkspaceSearch>
}
