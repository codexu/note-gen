import {
  inspectChatImage, readImageBlob,
  type ImageInspectionCrop,
} from '@/lib/chat-image-context'
import { enhanceImagePrompt, prepareReference, imageModelOptions, imageSizes, normalizeImageSize, resolveImageModels } from '@/lib/ai/image-generation'
import { isMainlandChinaAppStore } from '@/lib/ai/storefront-policy'
import { createImageRecord, insertImagesInNote, readReference, type ImageRecord } from '@/lib/ai/image-library'
import { choices, normalizeImagePreferences, outputSize } from '@/lib/ai/image-preferences'
import { getSkillWorkspaceIdentity } from '@/lib/skills/runtime'
import { getWorkspacePath } from '@/lib/workspace'
import useSettingStore from '@/stores/setting'
import type { AgentTool, AgentContextSnapshot, AgentChange } from '../types'

const imageInspectTool: AgentTool = {
  name: 'image_inspect',
  title: '深入识别图片',
  description: 'Inspect a user-uploaded image again when persisted OCR or visual context is insufficient. Use the exact imageId from Available image attachments. The optional crop uses normalized 0-1 coordinates.',
  category: 'image',
  risk: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      imageId: {
        type: 'string',
        description: 'Exact image ID from the current image attachment context.',
      },
      prompt: {
        type: 'string',
        description: 'Focused question about the image. Include the exact detail that must be inspected.',
      },
      crop: {
        type: 'object',
        description: 'Optional normalized crop rectangle. x, y, width, and height are numbers from 0 to 1.',
        properties: {
          x: { type: 'number' },
          y: { type: 'number' },
          width: { type: 'number' },
          height: { type: 'number' },
        },
        required: ['x', 'y', 'width', 'height'],
        additionalProperties: false,
      },
    },
    required: ['imageId', 'prompt'],
    additionalProperties: false,
  },
  execute: async (input, context) => {
    const imageId = typeof input.imageId === 'string' ? input.imageId : ''
    const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : ''
    const attachment = context.context.imageAttachments?.find(image => image.imageId === imageId)
    if (!attachment) {
      return {
        ok: false,
        message: '图片不存在或已不在本轮可访问范围内。',
        error: 'IMAGE_ATTACHMENT_NOT_AVAILABLE',
      }
    }
    if (!prompt) {
      return {
        ok: false,
        message: '必须提供明确的图片检查问题。',
        error: 'IMAGE_INSPECTION_PROMPT_REQUIRED',
      }
    }

    const cropValue = input.crop
    const crop = cropValue && typeof cropValue === 'object' && !Array.isArray(cropValue)
      ? cropValue as Partial<ImageInspectionCrop>
      : undefined
    const validCrop = crop
      && [crop.x, crop.y, crop.width, crop.height].every(value => typeof value === 'number')
      ? crop as ImageInspectionCrop
      : undefined

    try {
      const result = await inspectChatImage(
        {
          id: attachment.imageId,
          url: attachment.sourceUrl,
          name: attachment.name,
        },
        prompt,
        context.signal,
        validCrop
      )
      if (result.status !== 'completed') {
        return {
          ok: false,
          message: '图片重新识别未返回有效内容。',
          data: result,
          error: result.errorCode || 'IMAGE_INSPECTION_FAILED',
        }
      }
      return {
        ok: true,
        message: `已重新识别图片 ${attachment.name}。`,
        data: {
          imageId: result.imageId,
          name: result.name,
          method: result.method,
          crop: validCrop,
          ocrText: result.ocrText,
          visualAnalysis: result.visualAnalysis,
        },
      }
    } catch (error) {
      return {
        ok: false,
        message: `图片重新识别失败：${String(error)}`,
        error: 'IMAGE_INSPECTION_FAILED',
      }
    }
  },
}

export const missingImageModel = {
  ok: false, error: 'IMAGE_MODEL_REQUIRED', message: '请在「设置 → AI 生图」检查默认模型、编辑能力及关联的参考图。不要自动重试或忽略参考图。',
}

export async function prepareImageGeneration(input: Record<string, unknown>, context: AgentContextSnapshot) {
  const hideBuiltIn = await isMainlandChinaAppStore()
  const settings = useSettingStore.getState()
  const preferences = normalizeImagePreferences(settings.imagePreferences)
  if (!preferences.agent || !['chat', 'canvas', 'note', 'auto'].includes(String(input.target))) return
  const ids = Array.isArray(input.references) ? input.references : []
  if (ids.length > 4 || ids.some(id => typeof id !== 'string')) return
  const references: Array<{ path: string } | { url: string; id: string; name: string }> = []
  for (const id of ids) {
    if (id === 'last' && context.lastGeneratedImage) {
      references.push({ path: context.lastGeneratedImage.imagePath })
    } else if (id === 'selection' && context.activeCanvasId) {
      const store = (await import('@/stores/canvas')).default.getState()
      const selection = store.selectionContext
      if (selection?.canvasId !== context.activeCanvasId) return
      const selected = store.documents[context.activeCanvasId]?.nodes.filter(item =>
        item.type === 'image' && selection.nodes.some(entry => entry.id === item.id))
      if (!selected?.length) return
      for (const item of selected) if (item.data.imagePath) references.push({ path: item.data.imagePath })
    } else {
      const attachment = context.imageAttachments?.find(item => item.imageId === id)
      if (!attachment) return
      references.push({ url: attachment.sourceUrl, id, name: attachment.name })
    }
  }
  if (references.length > 4 || references.length < ids.length) return
  const models = imageModelOptions(settings.aiModelList, hideBuiltIn)
  const { model, editModel } = resolveImageModels(models, settings.imageGenerationModel, preferences.editModel)
  const selected = references.length ? editModel : model
  if (!selected || selected.capabilities.comfy && references.length > 1) return
  const target = input.target === 'chat' || input.target === 'canvas' || input.target === 'note' ? input.target
    : context.activeCanvasId && preferences.canvas === 'insert' ? 'canvas'
    : !context.activeCanvasId && context.activeFilePath?.match(/\.md$/i) && preferences.note !== 'preview' ? 'note' : 'chat'
  if (target === 'canvas' && !context.activeCanvasId || target === 'note' && !context.activeFilePath?.match(/\.md$/i)) return
  const size = normalizeImageSize(input.size ?? settings.imageGenerationSize)
  if (input.size && !selected.capabilities.sizes.includes(size)) return
  for (const key of ['quality', 'background', 'format', 'style', 'resolution', 'language'] as const) {
    if (input[key] !== undefined) Object.assign(preferences, { [key]: input[key] })
  }
  const caps = selected.capabilities
  if (input.background && input.background !== 'auto' && !caps.transparent) return
  if (input.resolution && input.resolution !== 'auto' && !caps.custom) return
  if (!caps.gpt && [input.quality, input.format].some(value => value && value !== 'auto')) return
  const count = typeof input.count === 'number' && [1, 2, 3, 4].includes(input.count) ? input.count : Number(preferences.count)
  return {
    selected, size, preferences: normalizeImagePreferences(preferences), references, target, count,
    dimensions: outputSize(size, preferences.resolution, selected.capabilities.custom),
    position: input.position === 'start' ? 'start' as const : input.position === 'end' ? 'end' as const : 'cursor' as const,
  }
}

const imageGenerateTool: AgentTool = {
  name: 'image_generate',
  title: 'AI 生图',
  description: 'Generate images, or edit supplied references, only on user request. Charges may apply. Omit optional settings to use defaults. Use auto unless a destination was specified.',
  category: 'image',
  risk: 'file-create',
  inputSchema: {
    type: 'object',
    properties: {
      prompt: { type: 'string', description: 'Visual description with literal text. Only include relevant user-provided details.' },
      target: { type: 'string', enum: ['auto', 'chat', 'canvas', 'note'] },
      position: { type: 'string', enum: ['start', 'cursor', 'end'], description: 'Placement within an open Markdown note.' },
      count: { type: 'integer', enum: [1, 2, 3, 4] },
      references: { type: 'array', maxItems: 4, items: { type: 'string' }, description: 'Only when asked to edit or use references. Use last for the last generation, selection for selected canvas images, or exact uploaded image IDs.' },
      size: { type: 'string', enum: [...imageSizes], description: 'Aspect ratio preset. 1536x864 is 16:9, 864x1536 is 9:16.' },
      quality: { type: 'string', enum: [...choices.quality] },
      style: { type: 'string', enum: [...choices.style] },
      background: { type: 'string', enum: [...choices.background] },
      language: { type: 'string', enum: [...choices.language] },
      resolution: { type: 'string', enum: [...choices.resolution] },
      format: { type: 'string', enum: [...choices.format] },
    },
    required: ['prompt', 'target'],
    additionalProperties: false,
  },
  execute: async (input, context) => {
    const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : ''
    const plan = context.imageGeneration ?? await prepareImageGeneration(input, context.context)
    if (!prompt || !plan || !useSettingStore.getState().imagePreferences.agent) return missingImageModel
    const { preferences, size, count, selected, target, position } = plan
    const canvasId = target === 'canvas' ? context.context.activeCanvasId : undefined
    const notePath = target === 'note' ? context.context.activeFilePath : undefined
    const { insertGeneratedImages, isCurrentCanvas } = await import('@/lib/canvas/insert-image')
    if (canvasId && !isCurrentCanvas(canvasId)) {
      return { ok: false, error: 'NO_ACTIVE_CANVAS', message: '请先关联当前画布，本次未生成图片。' }
    }
    const signal = context.signal ?? new AbortController().signal
    const workspace = await getWorkspacePath()
    const identity = getSkillWorkspaceIdentity(workspace)
    const interrupted = { ok: false, error: 'IMAGE_INTERRUPTED', message: '任务取消或工作区已切换。请勿自动重试。' }
    if (signal.aborted || context.workspaceIdentity && identity !== context.workspaceIdentity) return interrupted
    const records: ImageRecord[] = []
    try {
      const references = await Promise.all(plan.references.map(async ref => {
        const blob = 'path' in ref ? await readReference(ref.path) : await readImageBlob(ref)
        return (await prepareReference(blob)).file
      }))
      if (identity !== getSkillWorkspaceIdentity(await getWorkspacePath()) || signal.aborted) return interrupted
      const text = preferences.enhance ? await enhanceImagePrompt(prompt, signal) : prompt
      for (let i = 0; i < count; i++) {
        records.push(await createImageRecord({ model: selected, prompt: text, size, options: preferences,
          signal, references, workspace, notePath }))
      }
    } catch {
      if (signal.aborted) return interrupted
      if (!records.length) return { ok: false, error: 'IMAGE_GENERATION_FAILED', message: '生图或保存失败，请检查参考图、模型连接、图片尺寸和保存目录。请勿自动重试。' }
    }
    if (signal.aborted || getSkillWorkspaceIdentity(await getWorkspacePath()) !== identity) return interrupted
    const nodeIds = canvasId ? await insertGeneratedImages(canvasId, records, signal).catch(() => undefined) : undefined
    const inserted = notePath && await insertImagesInNote(notePath, records, position, signal).catch(() => false)
    const changes: AgentChange[] = []
    if (canvasId && nodeIds || inserted && notePath) changes.push({
      id: crypto.randomUUID(), type: canvasId ? 'canvas' : 'editor', target: canvasId || notePath || '',
      reversible: false, summary: '插入 AI 生成的图片',
    })
    const images = records.map(({ imagePath, width, height }, index) => ({
      imagePath, width, height, ...(nodeIds && { canvasId, nodeId: nodeIds[index] }), ...(inserted && { notePath }),
    }))
    return {
      ok: true,
      message: [
        '已生成 ' + images.length + ' 张图片并显示在对话中。',
        nodeIds ? '已插入画布。' : inserted ? '已插入笔记。' : target !== 'chat' ? '目标已切换或无法编辑，未插入。' : '',
        records.length < count ? '部分图片失败，请勿自动重试。' : '',
        records.some(item => item.uploadFailed) ? '图床上传失败，已保留本地文件。' : '',
        records.some(item => item.historyFailed) ? '未能更新生图历史。' : '',
      ].join(''),
      data: { images }, changes,
    }
  },
}

const insertLastImageTool: AgentTool = {
  name: 'canvas_insert_generated_image',
  title: '插入上次生成的图片',
  description: 'Insert the most recent generated image from a previous turn into the current canvas, or the current note if no canvas is linked. Reuse without regenerating.',
  category: 'image',
  risk: 'editor-write',
  inputSchema: {
    type: 'object', properties: { position: { type: 'string', enum: ['start', 'cursor', 'end'] } },
    required: [], additionalProperties: false,
  },
  execute: async (input, context) => {
    const { activeCanvasId, activeFilePath, lastGeneratedImage: image } = context.context
    const { insertGeneratedImage } = await import('@/lib/canvas/insert-image')
    const { isSafeWorkspaceFile } = await import('@/lib/sync/static-asset-sync-queue')
    if (!image || !await isSafeWorkspaceFile(image.imagePath).catch(() => false)) {
      return { ok: false, error: 'IMAGE_UNAVAILABLE', message: '上次生成的图片不可用，请勿重新生图。' }
    }
    if (context.workspaceIdentity && getSkillWorkspaceIdentity(await getWorkspacePath()) !== context.workspaceIdentity) {
      return { ok: false, error: 'WORKSPACE_CHANGED', message: '工作区已切换，未插入图片。' }
    }
    const record = { ...image, label: image.imagePath.split('/').pop() || 'AI' }
    const position = input.position === 'start' || input.position === 'end' ? input.position : 'cursor'
    const success = activeCanvasId ? await insertGeneratedImage(activeCanvasId, record, context.signal)
      : activeFilePath && await insertImagesInNote(activeFilePath, [record], position, context.signal)
    if (!success) return { ok: false, error: 'NO_ACTIVE_TARGET', message: '目标已切换或无法编辑，未插入图片。' }
    return {
      ok: true, message: activeCanvasId ? '已将图片插入当前画布。' : '已将图片插入当前笔记。',
      changes: [{ id: crypto.randomUUID(), type: activeCanvasId ? 'canvas' : 'editor',
        target: activeCanvasId || activeFilePath || '', reversible: false, summary: '插入 AI 生成的图片' }],
    }
  },
}

export const imageTools = [imageInspectTool, imageGenerateTool, insertLastImageTool]
