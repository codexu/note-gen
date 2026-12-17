import type { AgentTool } from './types'
import { getSkillScriptPermissionKey } from '@/lib/skills/runtime'

export interface SessionApprovalScope {
  type: 'runtime-script'
  permissionKey: string
}

export function getSessionApprovalScope(
  toolName: string,
  tool: AgentTool | undefined,
  params: Record<string, unknown>
): SessionApprovalScope | null {
  if (!tool) {
    return null
  }

  if (toolName === 'skill_exec_command' && tool.name === toolName) {
    const permissionKey = getSkillScriptPermissionKey(params)
    return permissionKey ? { type: 'runtime-script', permissionKey } : null
  }

  return null
}

export function matchesSessionApproval(
  approvedConversationId: number | null,
  activeConversationId: number | null,
  approvedRuntimeScriptKey: string | null,
  scope: SessionApprovalScope | null
): boolean {
  if (!scope || approvedConversationId === null || activeConversationId === null) {
    return false
  }

  if (approvedConversationId !== activeConversationId) {
    return false
  }

  return approvedRuntimeScriptKey === scope.permissionKey
}
