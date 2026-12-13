import { AiConfig } from '@/app/core/setting/config'
import bundledPolicy from '../../config/notegen-model-policy.json'

export const noteGenDefaultModels: AiConfig[] = [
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
