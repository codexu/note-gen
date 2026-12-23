import { readDir, stat, BaseDirectory, DirEntry } from "@tauri-apps/plugin-fs";
import { getFilePathOptions, getWorkspacePath } from "./workspace";
import { join } from "@tauri-apps/api/path";

export interface MarkdownFile {
  name: string;
  path: string;
  relativePath: string;
  modifiedAt?: Date;
  /** 文件元数据（仅在 includeMetadata=true 时返回） */
  metadata?: {
    size?: number;           // 文件大小（字节）
    modifiedAt?: Date;       // 最后修改时间
    createdAt?: Date;        // 创建时间
    accessedAt?: Date;       // 最后访问时间
    isReadOnly?: boolean;    // 是否只读
  };
}

// 文件夹关联接口
export interface LinkedFolder {
  name: string;           // 文件夹名称
  path: string;           // 完整路径
  relativePath: string;   // 相对路径
  fileCount: number;      // 包含的markdown文件数量
  indexedCount: number;   // 已索引的文件数量
}

// 统一的关联资源类型
export type LinkedResource = MarkdownFile | LinkedFolder;

// 类型守卫：判断是否为文件夹
export function isLinkedFolder(resource: LinkedResource): resource is LinkedFolder {
  return 'fileCount' in resource;
}

// 收集文件夹下的所有 Markdown 文件
export async function collectMarkdownFiles(folderPath: string): Promise<Array<{path: string, name: string}>> {
  const files: Array<{path: string, name: string}> = [];
  
  const processDirectory = async (dirPath: string) => {
    try {
      const workspace = await getWorkspacePath();
      const pathOptions = await getFilePathOptions(dirPath);
      
      let entries;
      if (workspace.isCustom) {
        entries = await readDir(pathOptions.path);
      } else {
        entries = await readDir(pathOptions.path, { baseDir: pathOptions.baseDir });
      }
      
      for (const entry of entries) {
        const entryPath = dirPath ? `${dirPath}/${entry.name}` : entry.name;
        
        // 过滤隐藏文件夹
        if (entry.name.startsWith('.')) {
          continue;
        }
        
        if (entry.isDirectory) {
          // 递归处理子目录
          await processDirectory(entryPath);
        } else if (entry.name.endsWith('.md')) {
          // 添加 Markdown 文件
          files.push({
            path: entryPath,
            name: entry.name
          });
        }
      }
    } catch (error) {
      console.error(`读取目录 ${dirPath} 失败:`, error);
    }
  };
  
  await processDirectory(folderPath);
  return files;
}

/**
 * 获取工作区中所有Markdown文件（平铺所有文件夹）
 * @param includeMetadata 是否包含文件元数据（如修改时间），默认 false
 */
export async function getAllMarkdownFiles(
  includeMetadata: boolean = false,
  skipSymlinks = false,
  options?: { signal: AbortSignal; hiddenFolder?: string; onReadError: () => void },
): Promise<MarkdownFile[]> {
  const workspace = await getWorkspacePath();


  const files: MarkdownFile[] = [];

  // 递归处理目录的辅助函数
  async function processDirectory(dirPath: string, useCustomPath: boolean, relativePath: string = "", depth: number = 0): Promise<void> {
    if (options?.signal.aborted) return
    let entries: DirEntry[];

    try {
      if (useCustomPath) {
        entries = await readDir(dirPath);
      } else {
        entries = await readDir(dirPath, { baseDir: BaseDirectory.AppData });
      }

      for (const entry of entries) {
        if (options?.signal.aborted) return
        // 跳过隐藏文件和文件夹
        if (entry.name.startsWith('.') || (skipSymlinks && entry.isSymlink)
          || (entry.isDirectory && entry.name === options?.hiddenFolder)) {
          continue;
        }

        const currentRelativePath = relativePath ? `${relativePath}/${entry.name}` : entry.name;

        if (entry.isDirectory) {
          // 递归处理子目录
          const childPath = await join(dirPath, entry.name);
          await processDirectory(childPath, useCustomPath, currentRelativePath, depth + 1);
        } else if (entry.name.endsWith('.md') || (options && entry.name.toLowerCase().endsWith('.md'))) {
          // 添加Markdown文件
          const fullPath = useCustomPath
            ? await join(dirPath, entry.name)
            : currentRelativePath;

          const fileInfo: MarkdownFile = {
            name: entry.name,
            path: fullPath,
            relativePath: currentRelativePath
          };

          // 如果需要元数据，获取文件完整元数据
          if (includeMetadata) {
            try {
              const metadata = useCustomPath
                ? await stat(fullPath)
                : await stat(`article/${currentRelativePath}`, { baseDir: BaseDirectory.AppData });

              // 存储 modifiedAt 用于兼容
              fileInfo.modifiedAt = metadata.mtime ?? undefined;

              // 存储完整元数据
              fileInfo.metadata = {
                size: metadata.size,
                modifiedAt: metadata.mtime ?? undefined,
                createdAt: metadata.birthtime ?? undefined,
                accessedAt: metadata.atime ?? undefined,
                isReadOnly: metadata.readonly,
              };
            } catch (error) {
              console.warn(`[getAllMarkdownFiles] 获取文件元数据失败: ${currentRelativePath}`, error);
            }
          }

          files.push(fileInfo);
        }
      }
    } catch (error) {
      if (options?.signal.aborted) return
      options?.onReadError()
      console.error(`目录处理失败`, {
        dirPath,
        error: String(error),
        errorMessage: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // 开始处理根目录
  const rootPath = workspace.isCustom ? workspace.path : 'article';

  await processDirectory(rootPath, workspace.isCustom);

  return files;
}
