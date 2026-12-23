import { create } from 'zustand'

interface RecordingState {
  // 录音状态
  isStarting: boolean
  isRecording: boolean
  isPaused: boolean
  recordingDuration: number // 录音时长（秒）

  // 录音数据
  audioChunks: Blob[]
  mediaRecorder: MediaRecorder | null

  // 计时器
  timerId?: NodeJS.Timeout

  // 控制方法
  startRecording: (onInterrupted?: (audio: Blob) => void) => Promise<void>
  pauseRecording: () => void
  resumeRecording: () => void
  stopRecording: () => Promise<Blob | null>
  cancelRecording: () => void
  
  // 内部方法
  setRecordingDuration: (duration: number) => void
  resetState: () => void
}

// Separate dictation from saved recordings, but share the microphone lock.
let activeCapture: symbol | undefined

function createRecordingStore() {
  let capture: symbol | undefined
  let startedAt = 0
  let elapsed = 0
  let finishing = false
  return create<RecordingState>((set, get) => ({
    isStarting: false,
    isRecording: false,
    isPaused: false,
    recordingDuration: 0,
    audioChunks: [],
    mediaRecorder: null,

    setRecordingDuration: (duration) => set({ recordingDuration: duration }),

    startRecording: async (onInterrupted) => {
      if (activeCapture) throw new Error('麦克风正在使用中')
      const id = Symbol()
      capture = activeCapture = id
      set({ isStarting: true })
      let stream: MediaStream | undefined
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error('当前环境不支持麦克风录音，请检查 Android WebView 或应用权限配置')
        }

        // 请求麦克风权限
        stream = await navigator.mediaDevices.getUserMedia({ audio: true })
        if (activeCapture !== id) {
          stream.getTracks().forEach(track => track.stop())
          return
        }

        // 优先尝试更兼容的格式
        let mimeType = ''
        const supportedTypes = [
          'audio/wav',
          'audio/mp4',
          'audio/webm;codecs=opus',
          'audio/ogg;codecs=opus',
          'audio/webm'
        ]

        for (const type of supportedTypes) {
          if (MediaRecorder.isTypeSupported(type)) {
            mimeType = type
            break
          }
        }

        // 创建MediaRecorder实例
        const mediaRecorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)

        const chunks: Blob[] = []

        mediaRecorder.ondataavailable = (event) => {
          if (event.data.size > 0) {
            chunks.push(event.data)
          }
        }

        // Only a system stop delivers the recovery callback. Explicit stop
        // resolves its own promise and cancel has already cleared the owner.
        mediaRecorder.onstop = () => {
          mediaRecorder.stream.getTracks().forEach(track => track.stop())
          if (get().mediaRecorder !== mediaRecorder) return
          const interrupted = !finishing
          get().resetState()
          if (interrupted) onInterrupted?.(new Blob(chunks, {
            type: mediaRecorder.mimeType || chunks[0]?.type || 'audio/webm',
          }))
        }
        finishing = false
        mediaRecorder.start()
        elapsed = 0
        startedAt = performance.now()
        // The WebView may throttle timers while the app is inactive.
        const timerId = setInterval(() => {
          const state = get()
          if (state.mediaRecorder !== mediaRecorder || state.isPaused) return
          const duration = Math.floor((elapsed + performance.now() - startedAt) / 1000)
          if (duration !== state.recordingDuration) set({ recordingDuration: duration })
        }, 250)

        set({
          isStarting: false,
          isRecording: true,
          isPaused: false,
          audioChunks: chunks,
          mediaRecorder,
          recordingDuration: 0,
          timerId
        })

      } catch (error) {
        stream?.getTracks().forEach(track => track.stop())
        if (activeCapture !== id) return
        get().resetState()
        console.error('启动录音失败:', error)

        // 根据错误类型提供更具体的错误信息
        if (error instanceof DOMException) {
          if (error.name === 'NotAllowedError') {
            throw new Error('麦克风权限被拒绝，请在系统设置中允许 NoteGen 访问麦克风')
          } else if (error.name === 'NotFoundError') {
            throw new Error('未检测到麦克风设备，请连接麦克风后重试')
          } else if (error.name === 'NotReadableError') {
            throw new Error('麦克风正在被其他应用使用，请关闭其他应用后重试')
          }
        }

        throw new Error('无法启动录音，请检查麦克风设备和权限设置')
      }
    },

    pauseRecording: () => {
      const { mediaRecorder } = get()
      if (mediaRecorder?.state === 'recording') {
        mediaRecorder.pause()
        elapsed += performance.now() - startedAt
        set({ isPaused: true, recordingDuration: Math.floor(elapsed / 1000) })
      }
    },

    resumeRecording: () => {
      const { mediaRecorder } = get()
      if (mediaRecorder && mediaRecorder.state === 'paused') {
        mediaRecorder.resume()
        startedAt = performance.now()
        set({ isPaused: false })
      }
    },

    stopRecording: async (): Promise<Blob | null> => {
      const { mediaRecorder, audioChunks, timerId } = get()

      // 停止时清除计时器
      if (timerId) {
        clearInterval(timerId)
      }

      if (!mediaRecorder || mediaRecorder.state === 'inactive') {
        return null
      }

      finishing = true
      return new Promise((resolve) => {
        mediaRecorder.addEventListener('stop', () => {
          resolve(new Blob(audioChunks, { type: mediaRecorder.mimeType || audioChunks[0]?.type || 'audio/webm' }))
        }, { once: true })

        mediaRecorder.stop()
      })
    },

    cancelRecording: () => {
      const { mediaRecorder } = get()

      if (mediaRecorder && mediaRecorder.state !== 'inactive') {
        mediaRecorder.stop()
      }

      mediaRecorder?.stream.getTracks().forEach(track => track.stop())
      get().resetState()
    },

    resetState: () => {
      if (activeCapture === capture) activeCapture = undefined
      capture = undefined
      const { timerId } = get()
      // 重置时清除计时器
      if (timerId) {
        clearInterval(timerId)
      }
      set({
        isStarting: false,
        isRecording: false,
        isPaused: false,
        recordingDuration: 0,
        audioChunks: [],
        mediaRecorder: null,
        timerId: undefined
      })
    }
  }))
}

export const useDictationStore = createRecordingStore()
const useRecordingStore = createRecordingStore()
export default useRecordingStore
