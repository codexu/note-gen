export interface ToolConfirmationDisplayConfig {
  titleKey: string
  descriptionKey: string
  summaryFields?: string[]
  contentFields?: string[]
  parameterLabels?: Record<string, string>
  hiddenFields?: string[]
}

export interface ConfirmationPreviewField {
  name: string
  labelKey: string
  value: unknown
  displayType: 'text' | 'content' | 'json'
}

export interface ConfirmationPreview {
  titleKey: string
  descriptionKey: string
  fields: ConfirmationPreviewField[]
}

const TOOL_CONFIRMATION_DISPLAY: Record<string, ToolConfirmationDisplayConfig> = {
  conversation_archive: {
    titleKey: 'record.chat.input.agent.confirmation.tools.conversation_archive.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.conversation_archive.description',
    summaryFields: ['id'],
    parameterLabels: { id: 'record.chat.input.agent.confirmation.tools.conversation_rename.id' },
  },
  conversation_restore: {
    titleKey: 'record.chat.input.agent.confirmation.tools.conversation_restore.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.conversation_restore.description',
    summaryFields: ['id'],
    parameterLabels: { id: 'record.chat.input.agent.confirmation.tools.conversation_rename.id' },
  },
  conversation_create: {
    titleKey: 'record.chat.input.agent.confirmation.tools.conversation_create.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.conversation_create.description',
    summaryFields: ['title', 'content'],
    hiddenFields: ['mode'],
    contentFields: ['content'],
    parameterLabels: {
      title: 'record.chat.input.agent.confirmation.tools.conversation_create.conversationTitle',
      content: 'record.chat.input.agent.confirmation.tools.conversation_create.content',
    },
  },
  conversation_rename: {
    titleKey: 'record.chat.input.agent.confirmation.tools.conversation_rename.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.conversation_rename.description',
    summaryFields: ['id', 'title'],
    parameterLabels: {
      id: 'record.chat.input.agent.confirmation.tools.conversation_rename.id',
      title: 'record.chat.input.agent.confirmation.tools.conversation_create.conversationTitle',
    },
  },
  memory_create: {
    titleKey: 'record.chat.input.agent.confirmation.tools.create_memory.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.create_memory.description',
    summaryFields: ['content'],
    contentFields: ['content'],
    parameterLabels: {
      content: 'record.chat.input.agent.confirmation.tools.create_memory.content',
    },
    hiddenFields: ['category', 'scope', 'conflict_key'],
  },
  note_create_file: {
    titleKey: 'record.chat.input.agent.confirmation.tools.create_file.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.create_file.description',
    summaryFields: ['filePath', 'fileName', 'folderPath', 'content'],
    contentFields: ['content'],
  },
  create_file: {
    titleKey: 'record.chat.input.agent.confirmation.tools.create_file.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.create_file.description',
    summaryFields: ['filePath', 'content'],
    contentFields: ['content'],
  },
  note_update_file: {
    titleKey: 'record.chat.input.agent.confirmation.tools.update_file.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.update_file.description',
    summaryFields: ['filePath', 'content'],
    contentFields: ['content'],
  },
  editor_apply_transaction: {
    titleKey: 'record.chat.input.agent.confirmation.tools.update_editor_content.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.update_editor_content.description',
    summaryFields: ['filePath', 'operations'],
    contentFields: ['operations'],
  },
  editor_replace_range: {
    titleKey: 'record.chat.input.agent.confirmation.tools.replace_editor_content.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.replace_editor_content.description',
    summaryFields: ['content'],
    contentFields: ['content'],
  },
  editor_replace_lines: {
    titleKey: 'record.chat.input.agent.confirmation.tools.replace_editor_content.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.replace_editor_content.description',
    summaryFields: ['startLine', 'endLine', 'replaceContent'],
    contentFields: ['replaceContent'],
  },
  editor_insert_at_cursor: {
    titleKey: 'record.chat.input.agent.confirmation.tools.insert_at_cursor.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.insert_at_cursor.description',
    summaryFields: ['content'],
    contentFields: ['content'],
  },
  canvas_insert_generated_image: {
    titleKey: 'record.chat.input.agent.confirmation.tools.canvas_insert_generated_image.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.canvas_insert_generated_image.description',
  },
  image_generate: {
    titleKey: 'record.chat.input.agent.confirmation.tools.image_generate.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.image_generate.description',
    summaryFields: ['model', 'target', 'size', 'prompt'],
    contentFields: ['prompt'],
    parameterLabels: {
      model: 'canvas.imageGeneration.model',
      count: 'settings.imageGeneration.count',
      quality: 'settings.imageGeneration.quality',
      background: 'settings.imageGeneration.background',
      style: 'settings.imageGeneration.style',
      format: 'settings.imageGeneration.format',
      language: 'settings.imageGeneration.language',
      resolution: 'settings.imageGeneration.resolution',
      upload: 'settings.imageGeneration.upload',
      enhance: 'settings.imageGeneration.enhance',
      prefix: 'settings.imageGeneration.prefix',
      negative: 'settings.imageGeneration.negative',
      position: 'settings.imageGeneration.position',
      references: 'canvas.imageGeneration.reference',
      target: 'record.chat.input.agent.confirmation.tools.image_generate.target',
      size: 'record.chat.input.agent.confirmation.tools.image_generate.size',
      prompt: 'record.chat.input.agent.confirmation.tools.image_generate.prompt',
    },
  },
  canvas_apply_operations: {
    titleKey: 'record.chat.input.agent.confirmation.tools.canvas_apply_operations.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.canvas_apply_operations.description',
    summaryFields: ['operations'],
    contentFields: ['operations'],
  },
  canvas_create_diagram: {
    titleKey: 'record.chat.input.agent.confirmation.tools.canvas_apply_operations.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.canvas_apply_operations.description',
    summaryFields: ['replaceExisting', 'nodes', 'edges'],
    contentFields: ['nodes', 'edges'],
  },
  note_delete_file: {
    titleKey: 'record.chat.input.agent.confirmation.tools.delete_markdown_file.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.delete_markdown_file.description',
    summaryFields: ['filePath'],
  },
  folder_delete: {
    titleKey: 'record.chat.input.agent.confirmation.tools.delete_folder.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.delete_folder.description',
    summaryFields: ['folderPath'],
  },
  skill_exec_command: {
    titleKey: 'record.chat.input.agent.confirmation.tools.skill_exec_command.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.skill_exec_command.description',
    summaryFields: ['skill_id', 'script_id', 'program', 'language', 'code', 'args', 'workdir', 'create_dirs', 'timeout'],
    contentFields: ['code'],
  },
  skill_execute_script: {
    titleKey: 'record.chat.input.agent.confirmation.tools.execute_skill_script.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.execute_skill_script.description',
    summaryFields: ['skill_id', 'script_id', 'args'],
  },
  skill_install_python_dependencies: {
    titleKey: 'record.chat.input.agent.confirmation.tools.install_skill_python_dependencies.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.install_skill_python_dependencies.description',
    summaryFields: ['skill_id', 'packages'],
  },
  skill_run_code: {
    titleKey: 'record.chat.input.agent.confirmation.tools.run_skill_code.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.run_skill_code.description',
    summaryFields: ['skill_id', 'language', 'code', 'args', 'timeout'],
    contentFields: ['code'],
  },
  skill_install_program: {
    titleKey: 'record.chat.input.agent.confirmation.tools.install_skill_program.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.install_skill_program.description',
    summaryFields: ['skill_id', 'program'],
  },
  skill_install_node_dependencies: {
    titleKey: 'record.chat.input.agent.confirmation.tools.install_skill_node_dependencies.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.install_skill_node_dependencies.description',
    summaryFields: ['skill_id', 'packages'],
  },
  skill_install_package: {
    titleKey: 'record.chat.input.agent.confirmation.tools.install_skill.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.install_skill.description',
    summaryFields: ['name', 'scope', 'description', 'replaceExisting', 'removeFiles', 'files', 'instructions'],
    contentFields: ['files', 'instructions'],
  },
  skill_install_source: {
    titleKey: 'record.chat.input.agent.confirmation.tools.install_remote_skill.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.install_remote_skill.description',
    summaryFields: ['name', 'source', 'revision', 'scope', 'warnings', 'replaceExisting'],
  },
  skill_uninstall: {
    titleKey: 'record.chat.input.agent.confirmation.tools.uninstall_skill.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.uninstall_skill.description',
    summaryFields: ['skill_id', 'scope'],
  },
  create_files_batch: {
    titleKey: 'record.chat.input.agent.confirmation.tools.create_files_batch.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.create_files_batch.description',
    summaryFields: ['files'],
    contentFields: ['files'],
  },
  rename_file: {
    titleKey: 'record.chat.input.agent.confirmation.tools.rename_file.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.rename_file.description',
    summaryFields: ['filePath', 'newName'],
  },
  move_file: {
    titleKey: 'record.chat.input.agent.confirmation.tools.move_file.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.move_file.description',
    summaryFields: ['sourcePath', 'targetPath'],
  },
  copy_file: {
    titleKey: 'record.chat.input.agent.confirmation.tools.copy_file.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.copy_file.description',
    summaryFields: ['sourcePath', 'targetPath'],
  },
  replace_editor_content: {
    titleKey: 'record.chat.input.agent.confirmation.tools.replace_editor_content.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.replace_editor_content.description',
    summaryFields: ['content'],
    contentFields: ['content'],
  },
  insert_at_cursor: {
    titleKey: 'record.chat.input.agent.confirmation.tools.insert_at_cursor.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.insert_at_cursor.description',
    summaryFields: ['content'],
    contentFields: ['content'],
  },
  delete_markdown_file: {
    titleKey: 'record.chat.input.agent.confirmation.tools.delete_markdown_file.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.delete_markdown_file.description',
    summaryFields: ['filePath'],
  },
  delete_markdown_files_batch: {
    titleKey: 'record.chat.input.agent.confirmation.tools.delete_markdown_file.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.delete_markdown_file.description',
    summaryFields: ['count', 'filesPreview'],
    contentFields: ['filesPreview'],
  },
  delete_folder: {
    titleKey: 'record.chat.input.agent.confirmation.tools.delete_folder.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.delete_folder.description',
    summaryFields: ['folderPath', 'fileCount', 'filesPreview'],
    contentFields: ['filesPreview'],
  },
  delete_folders_batch: {
    titleKey: 'record.chat.input.agent.confirmation.tools.delete_folder.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.delete_folder.description',
    summaryFields: ['count', 'fileCount', 'foldersPreview', 'filesPreview'],
    contentFields: ['foldersPreview', 'filesPreview'],
  },
  execute_skill_script: {
    titleKey: 'record.chat.input.agent.confirmation.tools.execute_skill_script.title',
    descriptionKey: 'record.chat.input.agent.confirmation.tools.execute_skill_script.description',
    summaryFields: ['scriptName', 'command'],
  },
}

export function getToolConfirmationDisplay(toolName: string): ToolConfirmationDisplayConfig | undefined {
  return TOOL_CONFIRMATION_DISPLAY[toolName]
}

export function formatConfirmationPreview(
  toolName: string,
  params: Record<string, unknown>
): ConfirmationPreview {
  const config = getToolConfirmationDisplay(toolName)
  const hiddenFields = new Set(config?.hiddenFields ?? [])
  const orderedNames = config?.summaryFields?.filter(
    (field) => field in params && !hiddenFields.has(field)
  ) ?? []
  const remainingNames = Object.keys(params).filter(
    (name) => !orderedNames.includes(name) && !hiddenFields.has(name)
  )
  const fieldNames = [...orderedNames, ...remainingNames]
  const contentFields = new Set(config?.contentFields ?? [])

  return {
    titleKey: config?.titleKey ?? 'record.chat.input.agent.confirmation.fallback.title',
    descriptionKey: toolName === 'image_generate' && params.target === 'note'
      ? 'record.chat.input.agent.confirmation.tools.image_generate.noteDescription'
      : toolName === 'image_generate' && params.target === 'canvas'
      ? 'record.chat.input.agent.confirmation.tools.image_generate.canvasDescription'
      : toolName === 'conversation_create' && params.mode === 'handoff'
        ? 'record.chat.input.agent.confirmation.tools.conversation_create.handoff'
        : config?.descriptionKey ?? 'record.chat.input.agent.confirmation.fallback.description',
    fields: fieldNames.map((name) => ({
      name,
      labelKey: config?.parameterLabels?.[name]
        ?? `record.chat.input.agent.confirmation.params.${name}`,
      value: params[name],
      displayType: contentFields.has(name)
        ? 'content'
        : typeof params[name] === 'object' && params[name] !== null
          ? 'json'
          : 'text',
    })),
  }
}
