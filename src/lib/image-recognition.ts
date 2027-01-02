import { fetchAiDesc, fetchAiDescByImageResult } from '@/lib/ai/description'
import { getAISettings } from '@/lib/ai/utils'
import {
  RECORD_IMAGE_RECOGNITION_PROMPT,
  resolveImageRecognitionMaxTokens,
} from '@/lib/image-recognition-budget'
import ocr from '@/lib/ocr'

export type ImageRecognitionStage = 'vlm' | 'ocr' | 'description'

export interface ImageRecognitionResult {
  content: string
  desc: string
  method: 'vlm' | 'ocr' | 'none'
}

interface RecognizeImageOptions {
  imagePath?: string | null
  base64?: string | null
  prompt?: string
  maxTokens?: number
  shouldGenerateDescription?: boolean
  onProgress?: (stage: ImageRecognitionStage) => void
}

async function tryRecognizeWithVlm(
  base64: string,
  prompt: string,
  maxTokens: number
): Promise<{ content: string, truncated: boolean } | null> {
  const result = await fetchAiDescByImageResult(base64, prompt, maxTokens)
  const content = result?.content?.trim() ? result.content : null
  if (!content) return null
  return {
    content,
    truncated: Boolean(result?.truncated),
  }
}

async function recognizeWithOcr(
  imagePath?: string | null,
  shouldGenerateDescription = false,
  onProgress?: (stage: ImageRecognitionStage) => void
): Promise<ImageRecognitionResult> {
  if (!imagePath) {
    return {
      content: '',
      desc: '',
      method: 'none',
    }
  }

  onProgress?.('ocr')
  const content = await ocr(imagePath) || ''
  let desc = content

  if (shouldGenerateDescription && content.trim()) {
    onProgress?.('description')
    desc = await fetchAiDesc(content).then((res) => res || content) || content
  }

  return {
    content,
    desc,
    method: 'ocr',
  }
}

export async function recognizeImageWithFallback({
  imagePath,
  base64,
  prompt,
  maxTokens,
  shouldGenerateDescription = false,
  onProgress,
}: RecognizeImageOptions): Promise<ImageRecognitionResult> {
  try {
    const vlmConfig = base64 ? await getAISettings('imageMethodModel') : undefined
    if (base64 && vlmConfig?.model) {
      onProgress?.('vlm')
      const vlm = await tryRecognizeWithVlm(
        base64,
        prompt || RECORD_IMAGE_RECOGNITION_PROMPT,
        resolveImageRecognitionMaxTokens(maxTokens, vlmConfig.maxTokens),
      )

      if (vlm && !vlm.truncated) {
        return {
          content: vlm.content,
          desc: vlm.content,
          method: 'vlm',
        }
      }

      if (vlm?.truncated) {
        const ocrResult = await recognizeWithOcr(imagePath, shouldGenerateDescription, onProgress)
        if (ocrResult.content.trim()) {
          return ocrResult
        }
        return {
          content: vlm.content,
          desc: vlm.content,
          method: 'vlm',
        }
      }
    }
  } catch (error) {
    console.warn('VLM image recognition failed, falling back to OCR:', error)
  }

  return recognizeWithOcr(imagePath, shouldGenerateDescription, onProgress)
}
