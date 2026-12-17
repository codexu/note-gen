import { copyFile, exists, lstat, mkdir, remove } from '@tauri-apps/plugin-fs'
import { appDataDir } from '@tauri-apps/api/path'
import { resolveAttachmentChildPath, type RuntimeChatAttachment } from '@/lib/chat-attachments'
import { skillManager } from '@/lib/skills'
import {
  executeSkillCommand,
  SKILL_LANGUAGES,
  SKILL_PROGRAMS,
  getSkillTaskContext,
  getSkillWorkspaceIdentity,
  inspectSkillEnvironment,
  installSkillNodeDependencies,
  installSkillProgram,
} from '@/lib/skills/runtime'
import { ensureSafeWorkspaceRelativePath, getWorkspacePath } from '@/lib/workspace'
import useArticleStore from '@/stores/article'
import type { AgentTool, AgentToolResult } from '../types'

const MAX_INPUT_FILES = 20
const NODE_PACKAGE_SPEC = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:@\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)?$/

function skillIdFrom(input: Record<string, unknown>): string {
  const id = typeof input.skill_id === 'string' ? input.skill_id : ''
  const skill = skillManager.getSkill(id)
  if (!skill || skill.metadata.enabled === false) throw new Error('The Skill must be installed, enabled, and loaded in this task')
  return id
}

function errorResult(error: unknown, code: string): AgentToolResult {
  return { ok: false, message: error instanceof Error ? error.message : String(error), error: code }
}

async function refreshOutputFiles(paths: string[], workspaceIdentity: string): Promise<void> {
  if (!paths.length) return
  if (getSkillWorkspaceIdentity(await getWorkspacePath()) !== workspaceIdentity) return
  const store = useArticleStore.getState()
  if (paths.length > 20) {
    await store.loadFileTree()
    return
  }
  let inserted = false
  for (const path of paths) {
    if (getSkillWorkspaceIdentity(await getWorkspacePath()) !== workspaceIdentity) return
    inserted = store.insertLocalEntry(path, false) || inserted
    await store.ensurePathExpanded(path)
  }
  if (!inserted) await store.loadFileTree()
}

export const skillExecCommandTool: AgentTool = {
  name: 'skill_exec_command',
  title: '执行 Skill 命令',
  description: 'Execute one command in the loaded Skill’s persistent task directory. Choose exactly ONE entry point: script_id from skill_load, a supported document program, or language plus complete source code. Pass literal argv without the executable. Relative paths resolve from workdir, with no shell expansion. Reuse files across commands in this task. Stage original files with skill_prepare_inputs first. For a PDF conversion use program soffice with args ["--headless","--convert-to","pdf","report.docx"].',
  category: 'skill',
  risk: 'script',
  inputSchema: {
    type: 'object',
    properties: {
      skill_id: { type: 'string', description: 'Exact loaded Skill ID.' },
      script_id: { type: 'string', description: 'Exact registered script ID, e.g. office/unpack.py. Omit for program or code.' },
      program: { type: 'string', enum: SKILL_PROGRAMS, description: 'Document command available on this host.' },
      language: { type: 'string', enum: [...SKILL_LANGUAGES], description: 'Only for code. Use javascript for CommonJS require() without top-level await. Use javascript-module for ESM imports or top-level await.' },
      code: { type: 'string', description: 'Complete source, up to 128 KiB. Use SKILL_ROOT_DIR for package files and SKILL_OUTPUT_DIR for the shared task root.' },
      args: { type: 'array', items: { type: 'string' }, maxItems: 20, description: 'Exact string arguments. Use absolute staged paths for original inputs and paths relative to workdir for task files.' },
      workdir: { type: 'string', description: 'Optional subdirectory relative to the task root. Defaults to . for every call. Created if missing.' },
      create_dirs: { type: 'array', items: { type: 'string' }, maxItems: 20, description: 'Directories relative to the task root, independent of workdir, to create before execution, e.g. ["images"].' },
      timeout: { type: 'integer', minimum: 1000, maximum: 300000, description: 'Process timeout in milliseconds, default 60000.' },
    },
    required: ['skill_id'],
    additionalProperties: false,
  },
  execute: async (input, context) => {
    try {
      const skillId = skillIdFrom(input)
      const prepared = context.skillCommand
      if (!prepared || prepared.skillId !== skillId) throw new Error('Missing approved command snapshot.')
      const identity = context.workspaceIdentity ?? getSkillWorkspaceIdentity(await getWorkspacePath())
      const outcome = await executeSkillCommand(prepared, context.runId, identity, context.signal, context.onProgress)
      try {
        await refreshOutputFiles([
          ...(outcome.data.output_files || []),
          ...(outcome.data.partial_output_files || []),
        ], identity)
      } catch (error) {
        console.error('[skill_exec_command] Failed to refresh output files', error)
      }
      return { ok: outcome.success, message: outcome.message, error: outcome.error, data: outcome.data }
    } catch (error) {
      return errorResult(error, 'SKILL_COMMAND_FAILED')
    }
  },
}

export const installSkillNodeDependenciesTool: AgentTool = {
  name: 'skill_install_node_dependencies',
  title: '安装 Skill Node 依赖',
  description: 'Install explicitly named npm registry packages into a loaded Skill’s isolated runtime. Use package names or exact semver specs, such as docx or docx@9.5.1. URLs, local paths, flags, tags, and version ranges are rejected. This does not change the installed Skill package.',
  category: 'skill',
  risk: 'script',
  inputSchema: {
    type: 'object',
    properties: {
      skill_id: { type: 'string', description: 'Exact loaded Skill ID.' },
      packages: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 20, description: 'Exact npm registry package specs to install.' },
    },
    required: ['skill_id', 'packages'],
    additionalProperties: false,
  },
  execute: async (input, context) => {
    try {
      const skillId = skillIdFrom(input)
      if (!Array.isArray(input.packages) || !input.packages.length || input.packages.length > 20
        || !input.packages.every((value): value is string => typeof value === 'string' && value.length <= 200 && NODE_PACKAGE_SPEC.test(value))) {
        throw new Error('packages must contain 1–20 npm registry package names or exact semver specs')
      }
      const result = await installSkillNodeDependencies(skillId, input.packages, context.signal, undefined, context.workspaceIdentity)
      return { ok: true, message: `Installed Node dependencies for Skill "${skillId}": ${result.packages.join(', ')}.`, data: result }
    } catch (error) {
      return errorResult(error, 'SKILL_NODE_DEPENDENCY_INSTALL_FAILED')
    }
  },
}

export const inspectSkillEnvironmentTool: AgentTool = {
  name: 'skill_inspect_environment',
  title: '查看 Skill 运行环境',
  description: 'Inspect Python, Node.js, npm, Bash, and the supported document command dependencies for a loaded Skill. Includes managed Python distribution versions and direct npm packages. Null means unknown. A system Python is only used to bootstrap a clean virtual environment. Reads status only; does not install anything.',
  category: 'skill',
  risk: 'read',
  inputSchema: {
    type: 'object',
    properties: { skill_id: { type: 'string', description: 'Exact loaded Skill ID.' } },
    required: ['skill_id'],
    additionalProperties: false,
  },
  execute: async (input, context) => {
    try {
      const skillId = skillIdFrom(input)
      const environment = await inspectSkillEnvironment(skillId, undefined, context.workspaceIdentity)
      return { ok: true, message: 'Check pythonPackages and nodePackages against the Skill requirements. Install documented missing packages using the appropriate dependency tool.', data: environment }
    } catch (error) {
      return errorResult(error, 'SKILL_ENVIRONMENT_INSPECTION_FAILED')
    }
  },
}

function cleanRelativePath(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) throw new Error('A workspace-relative file path is required')
  const path = value.replace(/\\/g, '/')
  if (path.startsWith('/') || /^[a-zA-Z]:/.test(path) || path.split('/').some(segment => !segment || segment === '.' || segment === '..')) {
    throw new Error('Absolute paths and path traversal are not allowed')
  }
  return path
}

async function prepareInputDirectory(directory: string, cleanup = false): Promise<void> {
  const appRoot = (await appDataDir()).replace(/\\/g, '/').replace(/\/+$/, '')
  if (!directory.startsWith(`${appRoot}/skill-runtimes/`)) throw new Error('Invalid isolated Skill runtime directory')
  let current = appRoot
  for (const segment of directory.slice(appRoot.length + 1).split('/')) {
    current = `${current}/${segment}`
    if (!(await exists(current))) {
      if (cleanup) return
      await mkdir(current)
    }
    const info = await lstat(current)
    if (!info.isDirectory || info.isSymlink) throw new Error('Skill input staging cannot traverse symbolic links')
  }
  if (cleanup) await remove(directory, { recursive: true })
}

export const prepareSkillInputsTool: AgentTool = {
  name: 'skill_prepare_inputs',
  title: '准备 Skill 原始文件',
  description: 'Copy original binary or text inputs into a loaded Skill’s isolated runtime/inputs/<task_id> directory without changing the originals. Attachments must use IDs from this task’s attachment context; folder attachments require an exact relative file path. Workspace paths must be normalized relative paths. Returns absolute staged file paths for Python/JavaScript/Bash and registered scripts; use this instead of recreating attachments from summaries. Does not copy folders or follow symbolic links.',
  category: 'skill',
  risk: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      skill_id: { type: 'string', description: 'Exact loaded Skill ID.' },
      attachments: {
        type: 'array', maxItems: MAX_INPUT_FILES,
        items: {
          type: 'object',
          properties: {
            attachmentId: { type: 'string', description: 'ID from this task’s current attachment context.' },
            relativePath: { type: 'string', description: 'Required for a file inside a folder attachment; omit for a file attachment.' },
          },
          required: ['attachmentId'], additionalProperties: false,
        },
      },
      workspacePaths: { type: 'array', items: { type: 'string' }, maxItems: MAX_INPUT_FILES, description: 'Normalized paths relative to the current workspace, never absolute paths.' },
    },
    required: ['skill_id'],
    additionalProperties: false,
  },
  execute: async (input, context) => {
    try {
      const skillId = skillIdFrom(input)
      const runtime = await getSkillTaskContext(skillId, context.runId, true, context.workspaceIdentity)
      if (input.attachments !== undefined && !Array.isArray(input.attachments)) throw new Error('attachments must be an array')
      if (input.workspacePaths !== undefined && !Array.isArray(input.workspacePaths)) throw new Error('workspacePaths must be an array')
      const attachmentRequests = Array.isArray(input.attachments) ? input.attachments : []
      const workspaceRequests = Array.isArray(input.workspacePaths) ? input.workspacePaths : []
      if (!attachmentRequests.length && !workspaceRequests.length) throw new Error('Choose at least one current attachment or workspace file')
      if (attachmentRequests.length + workspaceRequests.length > MAX_INPUT_FILES) throw new Error(`At most ${MAX_INPUT_FILES} input files may be prepared per call`)
      const plans: Array<{ source: string; name: string; attachmentId?: string; relativePath?: string }> = []
      for (const value of attachmentRequests) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid attachment input')
        const request = value as Record<string, unknown>
        const attachment = context.context.attachments?.find(item => item.id === request.attachmentId)
        if (!attachment) throw new Error('The attachment is no longer available in this task')
        if ((await lstat(attachment.path)).isSymlink) throw new Error('Symbolic-link attachments are not supported')
        const relativePath = attachment.kind === 'folder' ? cleanRelativePath(request.relativePath) : ''
        if (attachment.kind === 'file' && request.relativePath) throw new Error('File attachments cannot have a relative child path')
        const source = await resolveAttachmentChildPath(attachment, relativePath)
        plans.push({ source, name: source.replace(/\\/g, '/').split('/').pop() || attachment.name, attachmentId: attachment.id, relativePath })
      }
      const workspaceAttachment: RuntimeChatAttachment = { id: 'workspace', kind: 'folder', name: 'workspace', readable: true, path: runtime.appArticleDir }
      for (const value of workspaceRequests) {
        const relativePath = await ensureSafeWorkspaceRelativePath(cleanRelativePath(value))
        const source = await resolveAttachmentChildPath(workspaceAttachment, relativePath)
        plans.push({ source, name: relativePath.split('/').pop() || relativePath, relativePath })
      }
      for (const plan of plans) {
        const info = await lstat(plan.source)
        if (!info.isFile || info.isSymlink) throw new Error('Skill inputs must be regular files; folders and symbolic links are not copied')
      }
      context.signal?.throwIfAborted()
      const taskInputs = runtime.runtimeDir + '/inputs/' + runtime.taskId
      const inputDirectory = taskInputs + '/' + crypto.randomUUID()
      await prepareInputDirectory(inputDirectory)
      context.onTaskCleanup?.(() => prepareInputDirectory(taskInputs, true))
      const files: Array<{ path: string; name: string; attachmentId?: string; relativePath?: string }> = []
      for (const [index, plan] of plans.entries()) {
        context.signal?.throwIfAborted()
        const folder = inputDirectory + '/' + (index + 1)
        await mkdir(folder)
        const path = folder + '/' + plan.name
        await copyFile(plan.source, path)
        files.push({ path, name: plan.name, attachmentId: plan.attachmentId, relativePath: plan.relativePath })
      }
      return { ok: true, message: `Prepared ${files.length} original input file(s). Originals are unchanged; pass the returned paths to Skill scripts or task code.`, data: { skill_id: skillId, input_directory: inputDirectory, files } }
    } catch (error) {
      return errorResult(error, 'SKILL_INPUT_PREPARATION_FAILED')
    }
  },
}

const INSTALLABLE_PROGRAMS = ['python', 'node', ...SKILL_PROGRAMS]

const installSkillProgramTool: AgentTool = {
  name: 'skill_install_program',
  title: '安装 Skill 系统程序',
  description: 'Install a missing system program via Homebrew on macOS. This changes the computer outside the Skill directory. Use only for a required missing program after skill_inspect_environment reports systemInstaller=homebrew. Do not install optional tools or run custom setup code.',
  category: 'skill',
  risk: 'script',
  inputSchema: {
    type: 'object',
    properties: {
      skill_id: { type: 'string', description: 'Exact loaded Skill ID.' },
      program: { type: 'string', enum: INSTALLABLE_PROGRAMS },
    },
    required: ['skill_id', 'program'],
    additionalProperties: false,
  },
  execute: async (input, context) => {
    try {
      const skillId = skillIdFrom(input)
      if (typeof input.program !== 'string' || !INSTALLABLE_PROGRAMS.includes(input.program)) {
        throw new Error('Unsupported system program')
      }
      await installSkillProgram(skillId, input.program, context.signal, context.workspaceIdentity)
      return { ok: true, message: input.program + ' is available. Check versions with skill_inspect_environment.' }
    } catch (error) {
      return errorResult(error, 'SKILL_PROGRAM_INSTALL_FAILED')
    }
  },
}

export const skillRuntimeTools = [skillExecCommandTool, installSkillProgramTool, installSkillNodeDependenciesTool, inspectSkillEnvironmentTool, prepareSkillInputsTool]
