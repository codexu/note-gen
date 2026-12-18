import type { createLowlight } from 'lowlight'

let commonLowlightPromise: Promise<ReturnType<typeof createLowlight>> | null = null

export function getCommonLowlight() {
  commonLowlightPromise ??= import('lowlight').then(({ common, createLowlight }) => createLowlight(common))
  return commonLowlightPromise
}

export interface CodeBlockLanguageOption {
  value: string
  label: string
  shortLabel: string
}

export const CODE_BLOCK_LANGUAGE_OPTIONS: CodeBlockLanguageOption[] = [
  { value: '__auto__', label: 'Auto Detect', shortLabel: 'AUTO' },
  { value: 'plaintext', label: 'Plain Text', shortLabel: 'TXT' },
  { value: 'bash', label: 'Bash', shortLabel: 'BASH' },
  { value: 'shell', label: 'Shell', shortLabel: 'SH' },
  { value: 'c', label: 'C', shortLabel: 'C' },
  { value: 'cpp', label: 'C++', shortLabel: 'C++' },
  { value: 'csharp', label: 'C#', shortLabel: 'C#' },
  { value: 'css', label: 'CSS', shortLabel: 'CSS' },
  { value: 'diff', label: 'Diff', shortLabel: 'DIFF' },
  { value: 'go', label: 'Go', shortLabel: 'GO' },
  { value: 'graphql', label: 'GraphQL', shortLabel: 'GQL' },
  { value: 'html', label: 'HTML', shortLabel: 'HTML' },
  { value: 'ini', label: 'INI', shortLabel: 'INI' },
  { value: 'java', label: 'Java', shortLabel: 'JAVA' },
  { value: 'javascript', label: 'JavaScript', shortLabel: 'JS' },
  { value: 'json', label: 'JSON', shortLabel: 'JSON' },
  { value: 'kotlin', label: 'Kotlin', shortLabel: 'KT' },
  { value: 'less', label: 'Less', shortLabel: 'LESS' },
  { value: 'lua', label: 'Lua', shortLabel: 'LUA' },
  { value: 'makefile', label: 'Makefile', shortLabel: 'MAKE' },
  { value: 'markdown', label: 'Markdown', shortLabel: 'MD' },
  { value: 'objectivec', label: 'Objective-C', shortLabel: 'OBJC' },
  { value: 'perl', label: 'Perl', shortLabel: 'PERL' },
  { value: 'php', label: 'PHP', shortLabel: 'PHP' },
  { value: 'python', label: 'Python', shortLabel: 'PY' },
  { value: 'r', label: 'R', shortLabel: 'R' },
  { value: 'ruby', label: 'Ruby', shortLabel: 'RB' },
  { value: 'rust', label: 'Rust', shortLabel: 'RS' },
  { value: 'scss', label: 'SCSS', shortLabel: 'SCSS' },
  { value: 'sql', label: 'SQL', shortLabel: 'SQL' },
  { value: 'swift', label: 'Swift', shortLabel: 'SWIFT' },
  { value: 'typescript', label: 'TypeScript', shortLabel: 'TS' },
  { value: 'yaml', label: 'YAML', shortLabel: 'YAML' },
]
