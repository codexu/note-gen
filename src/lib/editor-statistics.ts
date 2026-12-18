export interface EditorStatistics {
  characters: number
  readingMinutes: number
}

export { markdownToPlainText } from './markdown-to-plain-text'

// Match the default editor statistics plugin. Whitespace includes line
// separators and non-breaking spaces used by empty Markdown paragraphs.
export function countWritingCharacters(text: string) {
  let count = 0
  for (const char of text) {
    if (!/\s/u.test(char)) count++
  }
  return count
}

export function getEditorStatistics(text: string): EditorStatistics {
  const normalizedText = text.trim()
  if (!normalizedText) {
    return {
      characters: 0,
      readingMinutes: 0,
    }
  }

  const characters = countWritingCharacters(normalizedText)
  const cjkCharacters = normalizedText.match(/\p{Script=Han}/gu)?.length ?? 0
  const nonCjkWords = normalizedText
    .replace(/\p{Script=Han}/gu, ' ')
    .match(/[\p{L}\p{N}]+(?:['’_-][\p{L}\p{N}]+)*/gu)?.length ?? 0
  const readingMinutes = Math.max(1, Math.ceil((cjkCharacters / 300) + (nonCjkWords / 200)))

  return {
    characters,
    readingMinutes,
  }
}
