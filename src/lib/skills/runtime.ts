import { appDataDir } from '@tauri-apps/api/path'
import { v5 as uuidV5 } from 'uuid'
import { Channel, invoke } from '@tauri-apps/api/core'
import { BaseDirectory, exists, mkdir } from '@tauri-apps/plugin-fs'
import { getWorkspacePath } from '@/lib/workspace'
import { isMobileDevice } from '@/lib/check'
import { skillManager } from './manager'
import type { SkillScope } from './types'

const DEFAULT_TIMEOUT_MS = 60_000
const MAX_TIMEOUT_MS = 300_000
const MAX_ARGUMENTS = 20
const MAX_ARGUMENT_LENGTH = 4096
const MAX_INLINE_CODE_BYTES = 128 * 1024
export const SKILL_PROGRAMS = ['pandoc', 'soffice', 'pdftoppm', 'pdftotext', 'qpdf', 'tesseract']
export const SKILL_LANGUAGES = ['python', 'javascript', 'javascript-module', 'bash'] as const
type SkillCodeLanguage = typeof SKILL_LANGUAGES[number]

export interface SkillRuntimeContext {
  skillId: string
  skillDir: string
  runtimeDir: string
  outputDir: string
  appArticleDir: string
  outputRelativeDir: string
}

type SkillCommand =
  | { kind: 'script'; id: string; hash: string }
  | { kind: 'code'; language: SkillCodeLanguage; code: string }
  | { kind: 'program'; name: string }

export interface PreparedSkillCommand {
  skillId: string
  scope: SkillScope
  command: SkillCommand
  args: string[]
  workdir: string
  createDirs: string[]
  timeoutMs: number
}

export interface SkillExecutionData {
  exit_code: number
  execution_time_ms: number
  working_directory: string
  runtime_directory: string
  output_directory: string
  script_id: string
  script_hash: string
  stdout: string
  stderr: string
  output_truncated: boolean
  output_files?: string[]
  timeout?: boolean
  cancelled?: boolean
  stdout_log?: string
  stderr_log?: string
  execution_id: string
  task_id: string
  language?: SkillCodeLanguage
  execution_succeeded?: boolean
  artifacts_verified?: false
  failure_type?: SkillFailureType
  missing_dependency?: SkillMissingDependency
  recovery_hint?: string
  partial_output_files?: string[]
  partial_outputs?: boolean
  output_scan_error?: string
}

export type SkillFailureType = 'missing_dependency' | 'code_error' | 'timeout' | 'cancelled' | 'runtime_error' | 'output_scan_error'

export interface SkillMissingDependency {
  kind: 'npm' | 'python'
  module: string
  package_spec?: string
}

export interface SkillExecutionOutcome {
  success: boolean
  error?: string
  message: string
  data: SkillExecutionData
}

export interface SkillPythonStatus {
  available: boolean
  managed: boolean
  interpreter?: string
  version?: string
}

export interface SkillPythonInstallResult {
  interpreter: string
  version: string
  packages: string[]
  stdout: string
  stderr: string
}

export interface SkillCommandStatus {
  name: string
  available: boolean
  path?: string
  version?: string
}

export interface SkillEnvironmentStatus {
  python: SkillPythonStatus
  node: SkillCommandStatus
  npm: SkillCommandStatus
  commands: SkillCommandStatus[]
  systemInstaller: 'homebrew' | null
  sandbox: 'macos-sandbox-exec' | null
  pythonPackages: Record<string, string> | null
  nodePackages: Record<string, string> | null
}

interface ProcessResult {
  code: number
  stdout: string
  stderr: string
  truncated: boolean
  timedOut: boolean
  aborted: boolean
  stdoutLog: string
  stderrLog: string
}

function stringList(value: unknown, field: string): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > MAX_ARGUMENTS
    || !value.every((item): item is string => typeof item === 'string' && !item.includes('\0')
      && new TextEncoder().encode(item).length <= MAX_ARGUMENT_LENGTH)) {
    throw new Error(field + ' must contain at most 20 strings of up to 4096 UTF-8 bytes each.')
  }
  return [...value]
}

function taskDirectory(value: unknown): string {
  if (value === '.') return value
  if (typeof value !== 'string' || new TextEncoder().encode(value).length > 1024
    || value.split('/').length > 12 || value.split('/').some(part => !part || part.startsWith('.') || /[\\:\0]/.test(part))) {
    throw new Error('Use a relative directory below the task root with / separators and no traversal.')
  }
  return value
}

// Snapshot the registered entry point and arguments before asking for approval.
function prepareSkillCommand(input: Record<string, unknown>): PreparedSkillCommand {
  if (isMobileDevice()) throw new Error('Local commands require the desktop app.')
  const skillId = typeof input.skill_id === 'string' ? input.skill_id : ''
  const skill = skillManager.getSkill(skillId)
  if (!skill || skill.metadata.enabled === false) throw new Error('Skill must be installed and enabled.')
  const choices = [input.script_id, input.program, input.code].filter(value => value !== undefined)
  if (choices.length !== 1 || (input.code === undefined && input.language !== undefined)) {
    throw new Error('Choose exactly one of script_id, program, or language with code.')
  }
  let command: SkillCommand
  if (input.script_id !== undefined) {
    const script = skill.scripts.find(item => item.name === input.script_id)
    if (!script) throw new Error('Use an exact registered script_id from skill_load. For more entries, read the resource index using skill_read_resource with path ".".')
    command = { kind: 'script', id: script.name, hash: script.sha256 }
  } else if (input.program !== undefined) {
    if (typeof input.program !== 'string' || !SKILL_PROGRAMS.includes(input.program)) throw new Error('Unsupported document program.')
    command = { kind: 'program', name: input.program }
  } else {
    const language = SKILL_LANGUAGES.find(item => item === input.language)
    if (!language || typeof input.code !== 'string' || !input.code.trim() || input.code.includes('\0')
      || new TextEncoder().encode(input.code).length > MAX_INLINE_CODE_BYTES) {
      throw new Error('Provide a supported language and complete source up to 128 KiB.')
    }
    command = { kind: 'code', language, code: input.code }
  }
  const timeoutMs = input.timeout ?? DEFAULT_TIMEOUT_MS
  if (typeof timeoutMs !== 'number' || !Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > MAX_TIMEOUT_MS) {
    throw new Error('Timeout must be an integer between 1000 and 300000 ms.')
  }
  return {
    skillId, scope: skill.metadata.scope, command, timeoutMs,
    args: stringList(input.args, 'args'),
    workdir: taskDirectory(input.workdir ?? '.'),
    createDirs: stringList(input.create_dirs, 'create_dirs').map(taskDirectory),
  }
}

export function getSkillScriptPermissionKey(input: Record<string, unknown>): string | null {
  if (!input.script_id) return null
  try {
    const prepared = prepareSkillCommand(input)
    return prepared.command.kind === 'script' ? JSON.stringify(prepared) : null
  } catch {
    return null
  }
}

function isPathInside(candidate: string, parent: string): boolean {
  const normalizedCandidate = candidate.replace(/\\/g, '/').replace(/\/+$/, '')
  const normalizedParent = parent.replace(/\\/g, '/').replace(/\/+$/, '')
  return normalizedCandidate === normalizedParent || normalizedCandidate.startsWith(`${normalizedParent}/`)
}

function validateArguments(args: string[], context: SkillRuntimeContext & { taskId: string }) {
  // Inspect normalized paths only. Never reinterpret literals based on an
  // extension or on files that happen to exist in the workspace.
  for (const arg of args) {
    const normalized = arg.replace(/\\/g, '/')
    if (normalized.split('/').includes('..')) throw new Error('Path traversal is not allowed in Skill arguments.')
    if (normalized.startsWith('/') || /^[a-zA-Z]:\//.test(normalized)) {
      const inputDir = context.runtimeDir + '/inputs/' + context.taskId
      if (![context.skillDir, inputDir, context.outputDir].some(root => isPathInside(normalized, root))) {
        throw new Error('Use skill_prepare_inputs for files outside this task and Skill.')
      }
    }
  }
}

export async function preflightSkillCommand(
  input: Record<string, unknown>, runId: string, workspaceIdentity: string,
): Promise<PreparedSkillCommand> {
  const prepared = prepareSkillCommand(input)
  const context = await getSkillTaskContext(prepared.skillId, runId, false, workspaceIdentity)
  validateArguments(prepared.args, context)
  return prepared
}

async function ensureDir(path: string, baseDir?: BaseDirectory): Promise<void> {
  const present = baseDir ? await exists(path, { baseDir }) : await exists(path)
  if (!present) {
    if (baseDir) {
      await mkdir(path, { baseDir, recursive: true })
    } else {
      await mkdir(path, { recursive: true })
    }
  }
}

export async function getSkillRuntimeContext(skillId: string, scope?: SkillScope, prepareDirectories = true, expectedWorkspaceIdentity?: string): Promise<SkillRuntimeContext> {
  if (prepareDirectories && isMobileDevice()) {
    throw new Error('SKILL_RUNTIME_UNSUPPORTED_PLATFORM: Local Skill runtimes and dependency installation are available only in the desktop app. Text-only Skill instructions remain available on mobile.')
  }
  const workspace = await getWorkspacePath()
  const workspaceIdentity = getSkillWorkspaceIdentity(workspace)
  if (expectedWorkspaceIdentity !== undefined && expectedWorkspaceIdentity !== workspaceIdentity) {
    throw new Error('WORKSPACE_CHANGED: The workspace no longer matches the task that approved this Skill operation.')
  }
  const skill = skillManager.getSkill(skillId, scope)
  const fileInfo = skillManager.getSkillFileInfo(skillId, scope)
  if (!skill || !fileInfo) {
    throw new Error(`Cannot resolve Skill directory: ${skillId}`)
  }
  const appDataPath = (await appDataDir()).replace(/\\/g, '/').replace(/\/+$/, '')
  const appArticleDir = workspace.isCustom
    ? workspace.path.replace(/\\/g, '/').replace(/\/+$/, '')
    : `${appDataPath}/article`
  const packageDirectory = fileInfo.directory.replace(/\\/g, '/')
  if (packageDirectory.startsWith('/') || /^[a-zA-Z]:/.test(packageDirectory)
    || packageDirectory.split('/').some(segment => !segment || segment === '.' || segment === '..')) {
    throw new Error('Invalid installed Skill package directory')
  }
  const skillDir = `${skill.metadata.scope === 'global' ? appDataPath : appArticleDir}/${packageDirectory}`
  const workspaceHash = await hashText(appArticleDir)
  const runtimeScope = skill.metadata.scope === 'global' ? 'global' : `project-${workspaceHash.slice(0, 16)}`
  const runtimeOptions = { path: `skill-runtimes/${runtimeScope}/${skillId}`, baseDir: BaseDirectory.AppData }
  const runtimeDir = appDataPath + '/' + runtimeOptions.path
  const outputDir = appArticleDir + '/outputs/' + skillId

  if (getSkillWorkspaceIdentity(await getWorkspacePath()) !== workspaceIdentity) {
    throw new Error('WORKSPACE_CHANGED: The workspace changed while preparing the Skill environment. Run the task again in the intended workspace.')
  }
  if (prepareDirectories) {
    if (!workspace.isCustom) await ensureDir('article', BaseDirectory.AppData)
    await ensureDir(runtimeOptions.path, runtimeOptions.baseDir)
  }

  if (getSkillWorkspaceIdentity(await getWorkspacePath()) !== workspaceIdentity) {
    throw new Error('WORKSPACE_CHANGED: The workspace changed while preparing the Skill environment. Run the task again in the intended workspace.')
  }

  return {
    skillId,
    skillDir,
    runtimeDir,
    outputDir,
    appArticleDir,
    outputRelativeDir: `outputs/${skillId}`,
  }
}

export function getSkillTaskId(runId: string): string {
  return uuidV5(runId, uuidV5.URL)
}

export async function getSkillTaskContext(
  skillId: string, runId: string, prepare: boolean, workspaceIdentity?: string,
) {
  const base = await getSkillRuntimeContext(skillId, undefined, prepare, workspaceIdentity)
  const taskId = getSkillTaskId(runId)
  return {
    ...base,
    taskId,
    outputDir: base.outputDir + '/runs/' + taskId,
    outputRelativeDir: base.outputRelativeDir + '/runs/' + taskId,
  }
}

export function getSkillWorkspaceIdentity(workspace: Awaited<ReturnType<typeof getWorkspacePath>>): string {
  const normalized = workspace.path.replace(/\\/g, '/').replace(/\/+$/, '')
  const path = /^[a-zA-Z]:/.test(normalized) || normalized.startsWith('//') ? normalized.toLowerCase() : normalized
  return `${workspace.isCustom ? 'custom' : 'default'}:${path}`
}

async function hashText(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

export async function inspectSkillPython(skillId: string, scope?: SkillScope, expectedWorkspaceIdentity?: string): Promise<SkillPythonStatus> {
  const context = await getSkillRuntimeContext(skillId, scope, true, expectedWorkspaceIdentity)
  return await invoke<SkillPythonStatus>('inspect_skill_python', {
    request: {
      skillId,
      skillRoot: context.skillDir,
      runtimeDir: context.runtimeDir,
    },
  })
}

export async function installSkillPythonDependencies(
  skillId: string,
  packages: string[],
  signal?: AbortSignal,
  scope?: SkillScope,
  expectedWorkspaceIdentity?: string,
): Promise<SkillPythonInstallResult> {
  signal?.throwIfAborted()
  const context = await getSkillRuntimeContext(skillId, scope, true, expectedWorkspaceIdentity)
  const result = await invokeWithSkillCancellation<SkillPythonInstallResult>('install_skill_python_dependencies', {
    executionId: crypto.randomUUID(),
    skillId,
    skillRoot: context.skillDir,
    runtimeDir: context.runtimeDir,
    packages,
  }, signal)
  signal?.throwIfAborted()
  return result
}

export async function inspectSkillEnvironment(skillId: string, scope?: SkillScope, expectedWorkspaceIdentity?: string): Promise<SkillEnvironmentStatus> {
  const context = await getSkillRuntimeContext(skillId, scope, true, expectedWorkspaceIdentity)
  return invoke<SkillEnvironmentStatus>('inspect_skill_environment', {
    request: { skillId, skillRoot: context.skillDir, runtimeDir: context.runtimeDir },
  })
}

export async function installSkillProgram(
  skillId: string, program: string, signal?: AbortSignal, expectedWorkspaceIdentity?: string,
): Promise<void> {
  signal?.throwIfAborted()
  const context = await getSkillRuntimeContext(skillId, undefined, true, expectedWorkspaceIdentity)
  await invokeWithSkillCancellation<void>('install_skill_program', {
    executionId: crypto.randomUUID(), skillId, skillRoot: context.skillDir, runtimeDir: context.runtimeDir, program,
  }, signal)
  signal?.throwIfAborted()
}

export async function installSkillNodeDependencies(
  skillId: string,
  packages: string[],
  signal?: AbortSignal,
  scope?: SkillScope,
  expectedWorkspaceIdentity?: string,
): Promise<SkillPythonInstallResult> {
  signal?.throwIfAborted()
  const context = await getSkillRuntimeContext(skillId, scope, true, expectedWorkspaceIdentity)
  const result = await invokeWithSkillCancellation<SkillPythonInstallResult>('install_skill_node_dependencies', {
    executionId: crypto.randomUUID(), skillId, skillRoot: context.skillDir, runtimeDir: context.runtimeDir, packages,
  }, signal)
  signal?.throwIfAborted()
  return result
}

async function invokeWithSkillCancellation<T>(
  command: string,
  request: Record<string, unknown> & { executionId: string },
  signal?: AbortSignal,
  onOutput?: Channel<string>,
): Promise<T> {
  signal?.throwIfAborted()
  const { executionId } = request
  const abortHandler = () => {
    void invoke('cancel_skill_script', { executionId }).catch(error => {
      console.error('[skill-runtime] Failed to kill aborted process', error)
    })
  }
  signal?.addEventListener('abort', abortHandler, { once: true })

  try {
    return await invoke<T>(command, { request, onOutput })
  } finally {
    signal?.removeEventListener('abort', abortHandler)
  }
}

interface SkillFailure {
  type: SkillFailureType
  message: string
  recoveryHint: string
  missingDependency?: SkillMissingDependency
}

// Leave space for artifact paths, recovery guidance and the log locations in
// the model context. The structured result keeps the full captured streams.
function commandExcerpt(text: string): string {
  return text.length <= 1800 ? text : '[Showing the last 1800 characters]\n' + text.slice(-1800)
}

function describeProcessFailure(result: ProcessResult, timeoutMs: number, scriptId: string): SkillFailure {
  if (result.aborted) return { type: 'cancelled', message: 'Script execution was cancelled', recoveryHint: 'Stop this task. Do not retry a cancelled operation without a new user request.' }
  // recalc.py reports its own subprocess timeout as JSON on stdout and exits 1.
  if (/(?:^|\/)recalc\.py$/.test(scriptId) &&
    (result.timedOut || /LibreOffice timed out/i.test(result.stdout + '\n' + result.stderr))) {
    return {
      type: 'timeout',
      message: result.timedOut ? 'Workbook recalculation timed out.' : commandExcerpt(result.stdout || result.stderr),
      recoveryHint: 'Switch methods. Preserve the original XLSX and run program soffice with create_dirs ["converted"] and args ["--headless","--convert-to","xlsx","--outdir","converted","<actual workbook path>"] from the task root. Verify the new workbook with openpyxl in both formula and data_only modes before claiming recalculation succeeded.',
    }
  }
  if (result.timedOut) return { type: 'timeout', message: `Script execution timed out after ${timeoutMs}ms`, recoveryHint: 'Inspect any partial outputs and the process logs. Reduce or split the failing step before retrying.' }
  const message = commandExcerpt(result.stderr || result.stdout) || `Script failed with exit code ${result.code}`
  if (/SyntaxError: (?:await is only valid|Cannot use import statement outside a module)/.test(result.stderr)) {
    return {
      type: 'code_error', message,
      recoveryHint: 'For generated code with ES imports or top-level await use language javascript-module. For CommonJS use require() with an async function. No dependency installation is needed.',
    }
  }
  const nodeModule = /\b(?:MODULE_NOT_FOUND|ERR_MODULE_NOT_FOUND)\b/.test(result.stderr)
    ? result.stderr.match(/Cannot find (?:module|package) ["']([^"']+)["']/)?.[1]
    : undefined
  if (nodeModule && /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(nodeModule)) {
    return {
      type: 'missing_dependency', message,
      missingDependency: { kind: 'npm', module: nodeModule, package_spec: nodeModule },
      recoveryHint: `Node explicitly reported MODULE_NOT_FOUND for the registry package "${nodeModule}". Use skill_install_node_dependencies for this exact package if the Skill requires it. Do not infer other packages from this error, or retry until installation succeeds.`,
    }
  }
  const pythonModule = result.stderr.match(/ModuleNotFoundError:\s+No module named ["']([^"']+)["']/)?.[1]
  if (pythonModule) {
    return {
      type: 'missing_dependency', message,
      missingDependency: { kind: 'python', module: pythonModule },
      recoveryHint: `Python could not import "${pythonModule}". Read the Skill's documented distribution requirements before calling skill_install_python_dependencies; import names are not reliable PyPI package names.`,
    }
  }
  if (/\b(?:ReferenceError|TypeError|SyntaxError|RangeError):|Traceback \(most recent call last\):/.test(result.stderr)) {
    return {
      type: 'code_error', message,
      recoveryHint: 'Use the traceback and the approved source to repair only the failing code. ReferenceError, TypeError, and API misuse are code errors, not evidence of missing packages. If partial outputs exist, inspect them first; avoid regenerating the whole document solely because a later logging or preview step failed.',
    }
  }
  return {
    type: 'runtime_error', message,
    recoveryHint: 'Read the original process logs and use skill_inspect_environment to confirm the required interpreter and system commands. A shell or external program failure is not evidence of a missing npm/PyPI package. Do not guess or install packages from generic stderr. Inspect partial outputs before retrying the failing step.',
  }
}

function buildExecutionOutcome(input: {
  context: SkillRuntimeContext
  result: ProcessResult
  startedAt: number
  timeoutMs: number
  scriptId: string
  scriptHash: string
  outputFiles: string[]
  outputScanError?: string
  executionId: string
  taskId: string
  cwd: string
  language?: SkillCodeLanguage
}): SkillExecutionOutcome {
  const { context, result, outputFiles, outputScanError } = input
  const executionSucceeded = result.code === 0 && !result.timedOut && !result.aborted
  const success = executionSucceeded && !outputScanError
  const failure: SkillFailure | undefined = !executionSucceeded
    ? describeProcessFailure(result, input.timeoutMs, input.scriptId)
    : outputScanError
      ? { type: 'output_scan_error', message: `Script exited successfully, but output discovery failed: ${outputScanError}`, recoveryHint: 'The original process succeeded. Inspect the output directory and logs before retrying; repair output discovery or inspect known artifact paths instead of rerunning the whole document generation.' }
      : undefined
  const recoveryHint = failure?.recoveryHint || 'Execution completed. Output existence does not verify contents or layout. Ordinary file exports do not require visual inspection. Render and inspect document pages when the user explicitly requests layout verification or the loaded Skill requires it; only then claim that layout was verified.'
  const partialOutputFiles = success ? [] : outputFiles
  const truncationNotice = result.truncated ? '\n\n[Output truncated; see the capped stdout/stderr logs.]' : ''
  return {
    success,
    error: failure?.message,
    message: [
      success
        ? `Command completed (exit code: ${result.code}, time: ${Date.now() - input.startedAt}ms).`
        : executionSucceeded
          ? `Script execution completed, but output discovery is incomplete (exit code: ${result.code}).\n${failure?.message || 'Output discovery failed'}`
          : `Script execution failed (exit code: ${result.code}).\n${failure?.message || 'Unconfirmed execution result'}`,
      outputFiles.length
        ? `${success ? 'Output files (not yet verified)' : 'Partial output candidates (not verified; task remains incomplete)'}:\n${outputFiles.map(path => `- ${path}`).join('\n')}`
        : '',
      success && !outputFiles.length ? 'No new or changed deliverables detected. Do not claim a file was produced.' : '',
      partialOutputFiles.length ? 'These files were detected before or after the failure and may already contain useful work. Inspect them and repair the failing step before regenerating the entire document. Their presence does not turn this failed execution into success.' : '',
      outputScanError ? `Output discovery error: ${outputScanError}. Original stdout, stderr, and exit code are preserved below.` : '',
      `Recovery: ${recoveryHint}`,
      `Output:\n${commandExcerpt(result.stdout) || '(no output)'}${truncationNotice}`,
    ].filter(Boolean).join('\n\n'),
    data: {
      exit_code: result.code,
      execution_time_ms: Date.now() - input.startedAt,
      working_directory: input.cwd,
      runtime_directory: context.runtimeDir,
      output_directory: context.outputDir,
      script_id: input.scriptId,
      script_hash: input.scriptHash,
      output_truncated: result.truncated,
      output_files: success ? outputFiles : [],
      partial_output_files: partialOutputFiles,
      partial_outputs: partialOutputFiles.length > 0,
      execution_succeeded: executionSucceeded,
      artifacts_verified: false,
      failure_type: failure?.type,
      missing_dependency: failure?.missingDependency,
      recovery_hint: recoveryHint,
      output_scan_error: outputScanError,
      timeout: failure?.type === 'timeout',
      cancelled: result.aborted,
      stdout_log: result.stdoutLog,
      stderr_log: result.stderrLog,
      execution_id: input.executionId,
      task_id: input.taskId,
      language: input.language,
      stdout: result.stdout,
      stderr: result.stderr,
    },
  }
}

export async function executeSkillCommand(
  prepared: PreparedSkillCommand, runId: string, workspaceIdentity?: string,
  signal?: AbortSignal, onProgress?: (message: string) => void,
): Promise<SkillExecutionOutcome> {
  const startedAt = Date.now()
  const executionId = crypto.randomUUID()
  const { skillId, command, timeoutMs, args, workdir, createDirs } = prepared
  signal?.throwIfAborted()
  const context = await getSkillTaskContext(skillId, runId, true, workspaceIdentity)
  const skill = skillManager.getSkill(skillId)
  if (!skill || skill.metadata.enabled === false || skill.metadata.scope !== prepared.scope
    || (command.kind === 'script' && !skill.scripts.some(script => script.name === command.id && script.sha256 === command.hash))) {
    throw new Error('Skill selection changed during approval. Load the intended Skill again.')
  }
  validateArguments(args, context)
  const launch = command.kind === 'code' ? { ...command, hash: await hashText(command.code) } : command
  const onOutput = new Channel<string>()
  let active = true
  onOutput.onmessage = message => {
    if (active && !signal?.aborted) onProgress?.(message)
  }
  try {
    const result = await invokeWithSkillCancellation<{
      exitCode: number
      stdout: string
      stderr: string
      outputTruncated: boolean
      timedOut: boolean
      cancelled: boolean
      stdoutLog: string
      stderrLog: string
      outputFiles: string[]
      outputScanError: string | null
    }>('run_skill_command', {
      executionId, taskId: context.taskId, skillId, skillRoot: context.skillDir,
      runtimeDir: context.runtimeDir, workspaceRoot: context.appArticleDir,
      command: launch, args, workdir, createDirs, timeoutMs,
    }, signal, onOutput)
    return buildExecutionOutcome({
      context, startedAt, timeoutMs, executionId, taskId: context.taskId,
      cwd: workdir === '.' ? context.outputDir : context.outputDir + '/' + workdir,
      scriptId: launch.kind === 'script' ? launch.id : launch.kind === 'program' ? launch.name : 'generated/' + launch.hash,
      scriptHash: launch.kind === 'program' ? '' : launch.hash,
      language: launch.kind === 'code' ? launch.language : undefined,
      outputFiles: result.outputFiles.map(path => context.outputRelativeDir + '/' + path),
      outputScanError: result.outputScanError ?? undefined,
      result: {
        code: result.exitCode, stdout: result.stdout, stderr: result.stderr,
        aborted: result.cancelled, timedOut: result.timedOut, truncated: result.outputTruncated,
        stdoutLog: result.stdoutLog, stderrLog: result.stderrLog,
      },
    })
  } finally {
    active = false
  }
}
