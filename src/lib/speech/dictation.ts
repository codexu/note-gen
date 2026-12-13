import { openRealtimeTranscription } from '@/lib/ai/tauri-client'
import { fetchAudioTranscription } from '@/lib/audio'
import { pcmToWav } from '@/lib/audio-converter'
import useSettingStore from '@/stores/setting'
import { transcriptionOptions } from './openai-compatible'
import { resolveDictationMode, resolveSttModel } from './preferences'

const RATE = 24000

interface LiveInput {
  append(samples: Float32Array): void
  finish(): Promise<string | null>
}

type Preview = (text: string) => void
type Transcribe = (blob: Blob, intermediate?: boolean) => Promise<string>

// Single-flight VAD. While a request is pending the next phrase stays in the
// buffer. A failed preview never replaces or discards the MediaRecorder backup.
function segmentedInput(transcribe: Transcribe, preview: Preview, builtin: boolean): LiveInput {
  let frames: Float32Array[] = []
  let length = 0
  let voiced = 0
  let quiet = 0
  let pending: Promise<void> | undefined
  let failed = false
  let text = ''
  let nextPreview = 0

  function takeClip() {
    const samples = new Float32Array(length)
    let offset = 0
    for (const frame of frames) {
      samples.set(frame, offset)
      offset += frame.length
    }
    frames = []
    length = voiced = quiet = 0
    return pcmToWav(samples, RATE)
  }

  function join(phrase: string) {
    const space = /[a-z0-9.!?]$/i.test(text) && /^[a-z0-9]/i.test(phrase)
    text += (space ? ' ' : '') + phrase
  }

  return {
    append(frame) {
      if (failed) return
      frames.push(frame)
      length += frame.length
      const energy = frame.reduce((sum, value) => sum + value * value, 0) / frame.length
      if (energy > 0.012 ** 2) {
        voiced += frame.length
        quiet = 0
      } else {
        quiet += frame.length
      }
      // Bound memory even when a microphone never drops below the noise floor.
      if (length > 120 * RATE) {
        frames = []
        failed = true
        return
      }
      if (pending || voiced < RATE * 0.24 || quiet < RATE * 0.65 || Date.now() < nextPreview) return
      nextPreview = Date.now() + (builtin ? 16000 : 1000)
      pending = transcribe(takeClip(), true).then(phrase => {
        if (!phrase) {
          failed = true
          return
        }
        join(phrase)
        preview(text)
      }).catch(() => { failed = true }).finally(() => { pending = undefined })
    },
    async finish() {
      await pending
      if (failed || !text) return null
      if (voiced) {
        const tail = await transcribe(takeClip())
        if (!tail) throw new Error('Missing final phrase')
        join(tail)
      }
      return text
    },
  }
}

// Use the device rate for WebViews that cannot connect a microphone to a
// different-rate context. Carry the fractional position across buffer boundaries.
function capture(stream: MediaStream, input: LiveInput) {
  const context = new AudioContext()
  try {
    const source = context.createMediaStreamSource(stream)
    const processor = context.createScriptProcessor(2048, 1, 1)
    const step = context.sampleRate / RATE
    let position = 0
    processor.onaudioprocess = event => {
      const data = event.inputBuffer.getChannelData(0)
      const frame = new Float32Array(Math.ceil((data.length - position) / step))
      for (let i = 0; i < frame.length; i++) {
        const start = Math.min(data.length - 1, Math.floor(position + i * step))
        const end = Math.min(data.length, Math.max(start + 1, Math.floor(position + (i + 1) * step)))
        let sum = 0
        for (let j = start; j < end; j++) sum += data[j]
        frame[i] = sum / (end - start)
      }
      position = Math.max(0, position + frame.length * step - data.length)
      input.append(frame)
    }
    source.connect(processor)
    processor.connect(context.destination)
    void context.resume().catch(() => {})
    return () => {
      processor.onaudioprocess = null
      source.disconnect()
      processor.disconnect()
      void context.close().catch(() => {})
    }
  } catch (error) {
    void context.close().catch(() => {})
    throw error
  }
}

export function startDictation(stream: MediaStream, signal: AbortSignal, preview: Preview) {
  const settings = useSettingStore.getState()
  const selected = resolveSttModel(settings)
  if (!selected || settings.speechToTextMode === 'local') throw new Error('No STT model')
  const { config, model } = selected
  const builtin = config.key === 'note-gen-free'
  const mode = resolveDictationMode(model.speech?.dictation ?? settings.dictationMode, model.model, builtin)
  const transcribe: Transcribe = (blob, intermediate) => {
    signal.throwIfAborted()
    return fetchAudioTranscription(blob, signal, settings, intermediate)
  }

  let live: LiveInput | undefined
  let release: (() => void) | undefined
  const stopCapture = () => {
    release?.()
    release = undefined
  }
  if (mode !== 'file' && window.AudioContext) {
    try {
      if (mode === 'realtime') {
        const socket = openRealtimeTranscription(config, transcriptionOptions(model, model.speech), signal, preview, model.speech?.realtimeQuery)
        // Replay the short handshake window into VAD only if the socket failed
        // before transcription. Later failures use the complete recording.
        let backup: LiveInput | undefined
        let buffered: Float32Array[] | undefined = []
        let bufferedSamples = 0
        live = {
          append(frame) {
            if (backup) return backup.append(frame)
            if (buffered && socket.unavailable) {
              backup = segmentedInput(transcribe, preview, false)
              for (const saved of buffered) backup.append(saved)
              buffered = undefined
              return backup.append(frame)
            }
            bufferedSamples += frame.length
            if (bufferedSamples > 12 * RATE) buffered = undefined
            buffered?.push(frame)
            socket.append(Int16Array.from(frame, x => Math.round(Math.max(-1, Math.min(1, x)) * 32767)))
          },
          async finish() {
            if (backup) return backup.finish()
            try {
              return await socket.finish()
            } catch (error) {
              if (!socket.unavailable) throw error
              return null
            }
          },
        }
      } else {
        live = segmentedInput(transcribe, preview, builtin)
      }
      release = capture(stream, live)
      signal.addEventListener('abort', stopCapture, { once: true })
    } catch {
      live = undefined
    }
  }

  return async (blob: Blob) => {
    stopCapture()
    const text = await live?.finish()
    signal.throwIfAborted()
    return text ?? transcribe(blob)
  }
}
