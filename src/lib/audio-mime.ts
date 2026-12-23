export const AUDIO_MIME_TYPES: Record<string, string> = {
  aac: 'audio/aac',
  flac: 'audio/flac',
  m4a: 'audio/mp4',
  mp3: 'audio/mpeg',
  mp4: 'audio/mp4',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  webm: 'audio/webm',
  wma: 'audio/x-ms-wma',
}

// Some mobile document providers return an empty or generic MIME type.
export function normalizeAudioFile(file: File): Blob {
  const extension = file.name.split('.').pop()?.toLowerCase() ?? ''
  const type = AUDIO_MIME_TYPES[extension]
  return typeof type === 'string' ? file.slice(0, file.size, type) : file
}

export function audioExtension(blob: Blob) {
  const type = blob.type.split(';')[0].trim().toLowerCase()
  if (type === 'audio/x-wav') return 'wav'
  if (type === 'audio/x-m4a') return 'm4a'
  if (type === 'audio/mp3') return 'mp3'
  if (type === 'audio/mp4') return 'mp4'
  return Object.keys(AUDIO_MIME_TYPES).find(ext => AUDIO_MIME_TYPES[ext] === type) ?? 'webm'
}
