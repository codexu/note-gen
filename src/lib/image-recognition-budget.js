export const RECORD_IMAGE_RECOGNITION_MAX_TOKENS = 4096

export const RECORD_IMAGE_RECOGNITION_PROMPT =
  'Read the image and return the text it contains. Keep the original language and paragraph breaks. If the image has no text, return a short description of what it shows.'

/**
 * @param {number | undefined} requested
 * @param {number | undefined} configured
 * @returns {number}
 */
export function resolveImageRecognitionMaxTokens(requested, configured) {
  if (typeof requested === 'number' && requested > 0) {
    return requested
  }
  if (typeof configured === 'number' && configured > 0) {
    return configured
  }
  return RECORD_IMAGE_RECOGNITION_MAX_TOKENS
}
