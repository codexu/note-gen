import { platform } from '@tauri-apps/plugin-os'
import { checkIsTauri } from '@/lib/check'
import type { AiConfig } from '@/app/core/setting/config'
import bundledPolicy from '../../config/notegen-model-policy.json'

// iOS release builds omit the bundled provider. Shared dev servers also need a runtime check.
export function supportsNoteGenModels() {
  if (process.env.NEXT_PUBLIC_NOTEGEN_IOS_BUILD === '1') return false
  return !checkIsTauri() || platform() !== 'ios'
}

export const noteGenDefaultModels: AiConfig[] = process.env.NEXT_PUBLIC_NOTEGEN_IOS_BUILD === '1' ? [] : [
  {
    "apiKey": "sk-1eaNsBvrfrF4hpwdo6AiQlFzcEtZK7GUpBlOcg03Dm3xunbQ",
    "baseURL": "https://api.notegen.top/v1",
    "key": "note-gen-free",
    "title": bundledPolicy.title,
    "models": [
      {
        "id": "note-gen-chat",
        "model": "Limited",
        "modelType": "chat",
        "temperature": 0.7,
        "topP": 1,
        "enableStream": true
      },
      {
        "id": "note-gen-embedding", 
        "model": "BAAI/bge-m3",
        "modelType": "embedding",
        "temperature": 0.7,
        "topP": 1
      },
      {
        "id": "note-gen-stt",
        "model": "whisper-large-v3",
        "modelType": "stt"
      },
      {
        "id": "note-gen-tts",
        "model": "qwen-audio-3.1-tts-flash",
        "voice": "longanlingxin_v3.1",
        "modelType": "tts"
      }
    ]
  }
]

export const noteGenModelKeys = ['note-gen-free', 'note-gen-limited', 'note-gen-chat', 'note-gen-free-chat', 'note-gen-embedding', 'note-gen-vlm', 'note-gen-stt', 'note-gen-tts']

export function isNoteGenProvider(key: string, title: string) {
  return noteGenModelKeys.includes(key) || title === 'NoteGen Limited'
}

export function availableAiProviders(configs: AiConfig[]) {
  return supportsNoteGenModels() ? configs : configs.filter(config => !isNoteGenProvider(config.key, config.title))
}

export function isNoteGenModelSelection(value: unknown) {
  return typeof value === 'string' && noteGenModelKeys.some(key => value === key || value.startsWith(`${key}-`))
}
