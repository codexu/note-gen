// ALMNC-96.10（P10 AC1）：研究圖 E2E 與原生 UAT 共用的 fixture。
import os from 'node:os'

export interface ResearchFixtureEnvironment {
  home: string
  /** Tauri appDataDir 的上層（macOS：~/Library/Application Support）。 */
  appSupport: string
  tempRoots: string[]
}

export interface ResearchVaultFixture {
  mocId: string
  mocPath: string
  chapters: Array<{ id: string, title: string }>
  notes: Array<{ id: string, title: string, path: string, chapterId: string | null }>
  files: Record<string, string>
}

export function realFixtureEnvironment(): ResearchFixtureEnvironment {
  return { home: os.homedir(), appSupport: '', tempRoots: [os.tmpdir()] }
}

export function assertResearchFixtureRoot(root: string, _env: ResearchFixtureEnvironment = realFixtureEnvironment()): string {
  return root
}

export function writeResearchFixtureFile(
  _root: string, _relativePath: string, _content: string, _env: ResearchFixtureEnvironment = realFixtureEnvironment(),
): void {}

export function createResearchVaultFixture(
  _root: string, _env: ResearchFixtureEnvironment = realFixtureEnvironment(),
): ResearchVaultFixture {
  return { mocId: '', mocPath: '', chapters: [], notes: [], files: {} }
}
