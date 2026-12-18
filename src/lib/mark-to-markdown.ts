import type { Mark } from "@/db/marks";
import { parseTodoMarkContent } from "@/app/core/main/mark/mark-list-item-content";

/**
 * Convert a Mark record to markdown format based on its type
 */
export function markToMarkdown(mark: Mark): string {
  switch (mark.type) {
    case 'text':
      // Text: insert content directly
      return mark.content || '';

    case 'todo': {
      const todo = parseTodoMarkContent(mark, { preserveFormatting: true });
      const title = (todo.title.trim() || mark.desc?.trim() || '').replace(/[\r\n]+/g, ' ');
      const task = `- [${todo.completed ? 'x' : ' '}] ${title}`;
      if (!todo.description.trim()) return task;

      // Keep description blocks inside the task, aligned with the list marker.
      const description = todo.description
        .replace(/\r\n?/g, '\n')
        .replace(/^\n+|\n+$/g, '')
        .replace(/^(?=.)/gm, '  ');
      return `${task}\n\n${description}`;
    }
    
    case 'image':
      // Image: insert as markdown image with description
      const imageDesc = mark.desc || 'image';
      return `![${imageDesc}](${mark.url})`;
    
    case 'scan':
      // Screenshot: similar to image
      const scanDesc = mark.desc || 'screenshot';
      return `![${scanDesc}](${mark.url})`;
    
    case 'link':
      // Link: insert as markdown link with description
      const linkDesc = mark.desc || mark.url;
      return `[${linkDesc}](${mark.url})`;
    
    case 'file':
      // File: insert file link first, then content (e.g., extracted PDF text)
      const fileName = mark.desc || 'file';
      const fileLink = `[${fileName}](${mark.url})`;
      const fileContent = mark.content || '';
      // 如果有内容，先插入文件链接，然后是内容
      return fileContent ? `${fileLink}\n\n${fileContent}` : fileLink;
    
    case 'recording':
      // Recording: insert content (transcription) with audio link
      const recordingContent = mark.content || '';
      const audioLink = mark.url ? `\n\n[🎵 Audio Recording](${mark.url})` : '';
      return recordingContent + audioLink;
    
    default:
      return mark.content || '';
  }
}
