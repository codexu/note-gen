import { create } from 'zustand'

interface RecordingState {
  // 录音状态
  isRecording: boolean
  isPaused: boolean
  recordingDuration: number // 录音时长（秒）

  // 录音数据
  audioChunks: Blob[]
  mediaRecorder: MediaRecorder | null

  // 计时器
  timerId?: NodeJS.Timeout

  // 控制方法
  startRecording: () => Promise<void>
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
  return create<RecordingState>((set, get) => ({
    isRecording: false,
    isPaused: false,
    recordingDuration: 0,
    audioChunks: [],
    mediaRecorder: null,

    setRecordingDuration: (duration) => set({ recordingDuration: duration }),

    startRecording: async () => {
      if (activeCapture) throw new Error('麦克风正在使用中')
      const id = Symbol()
      capture = activeCapture = id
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
        let mimeType = 'audio/webm'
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
        const mediaRecorder = new MediaRecorder(stream, { mimeType })

        const chunks: Blob[] = []

        mediaRecorder.ondataavailable = (event) => {
          if (event.data.size > 0) {
            chunks.push(event.data)
          }
        }

        // 系统中断录音时也要释放麦克风和计时器。
        mediaRecorder.onstop = () => {
          mediaRecorder.stream.getTracks().forEach(track => track.stop())
          if (get().mediaRecorder === mediaRecorder) get().resetState()
        }
        mediaRecorder.start()

        // 启动计时器，保存到 state
        const timerId = setInterval(() => {
          const state = get()
          if (state.isRecording && !state.isPaused) {
            set({ recordingDuration: state.recordingDuration + 1 })
          }
        }, 1000)

        set({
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
        set({ isPaused: true })
      }
    },

    resumeRecording: () => {
      const { mediaRecorder } = get()
      if (mediaRecorder && mediaRecorder.state === 'paused') {
        mediaRecorder.resume()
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
