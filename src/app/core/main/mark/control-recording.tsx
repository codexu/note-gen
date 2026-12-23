'use client'

import { getMarkById, insertMark } from "@/db/marks"
import useMarkStore from "@/stores/mark"
import { selectedSttId } from "@/lib/speech/preferences"
import useSettingStore from "@/stores/setting"
import useRecordingStore from "@/stores/recording"
import { Mic } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useTranslations } from 'next-intl'
import { toast } from '@/hooks/use-toast'
import { transcribeRecording, transcriptionErrorKey } from '@/lib/audio'
import { open } from '@tauri-apps/plugin-dialog'
import { readFile, writeFile, BaseDirectory, exists, mkdir } from '@tauri-apps/plugin-fs'
import { useEffect, useRef } from 'react'
import { audioExtension, normalizeAudioFile } from '@/lib/audio-mime'
import { mobileHaptic } from '@/lib/mobile-haptics'
import { replaceRecordBodyMarkdown } from './mark-list-item-content'
import { isMobileDevice } from '@/lib/check'
import { convertToWav } from '@/lib/audio-converter'
import emitter from '@/lib/emitter'
import { getTranscriptionFallbackMessage } from '@/lib/speech/transcription-fallback.ts'
import { useRecordCompletion } from './use-record-completion'
import { getDefaultRecordSaveTagId } from '@/lib/record-save-target'

function recordingQueueEntry() {
  return { queueId: crypto.randomUUID(), startTime: Date.now() }
}

export function ControlRecording({ shortcut }: { shortcut?: string } = {}) {
  const t = useTranslations();
  const sttModel = useSettingStore(selectedSttId);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const isMobile = isMobileDevice();
  const lastClickTime = useRef<number>(0);
  const clickTimer = useRef<NodeJS.Timeout | null>(null);
  const completeRecord = useRecordCompletion()
  const captureTag = useRef<Promise<number | null> | null>(null)

  const { addQueue, removeQueue } = useMarkStore()
  
  // 大模型录音
  const {
    isRecording,
    recordingDuration,
    startRecording,
    stopRecording,
  } = useRecordingStore()

  // 格式化录音时长
  const formatDuration = (seconds: number) => {
    const mins = Math.floor(seconds / 60)
    const secs = seconds % 60
    return `${mins}:${secs.toString().padStart(2, '0')}`
  }
  
  // 开始录音
  const handleStart = async () => {
    try {
      if (useRecordingStore.getState().isStarting) return
      if (isMobile) {
        const target = getDefaultRecordSaveTagId().catch(() => null)
        captureTag.current = target
        await startRecording(blob => { void saveMobileAudio(blob, target, true) })
        if (useRecordingStore.getState().isRecording) mobileHaptic('pickup')
      } else {
        await startRecording()
      }
    } catch (error) {
      toast({
        title: t('recording.error'),
        description: error instanceof Error ? error.message : t('recording.startError'),
        variant: 'destructive'
      })
    }
  }
  
  // 停止录音
  const handleStop = async () => {
    try {
      const target = captureTag.current
      if (useRecordingStore.getState().mediaRecorder?.state === 'inactive') return
      const audioBlob = await stopRecording()
      if (!audioBlob) {
        throw new Error(t('recording.noAudioData'))
      }
      
      if (isMobile) {
        await saveMobileAudio(audioBlob, target)
        return
      }

      // 转换为 WAV 格式
      const wavBlob = await convertToWav(audioBlob)
      
      // 创建队列ID
      const { queueId, startTime } = recordingQueueEntry()
      const tagId = await getDefaultRecordSaveTagId()
      
      // 添加到队列中显示识别中的状态
      addQueue({
        queueId,
        tagId,
        type: 'recording',
        progress: t('recording.processing'),
        startTime
      })

      // 后台异步识别（使用转换后的 WAV）
      processTranscription(wavBlob, queueId, tagId)
      
    } catch (error) {
      console.error('停止录音失败:', error)
      toast({
        title: t('recording.error'),
        description: error instanceof Error ? error.message : t('recording.startError'),
        variant: 'destructive'
      })
    }
  }
  
  // 保存音频文件到本地
  const saveAudioFile = async (audioBlob: Blob): Promise<string> => {
    const filename = `recording_${crypto.randomUUID()}.${audioExtension(audioBlob)}`
    const audioDir = 'recordings'
    
    // 确保目录存在
    const dirExists = await exists(audioDir, { baseDir: BaseDirectory.AppData })
    if (!dirExists) {
      await mkdir(audioDir, { baseDir: BaseDirectory.AppData, recursive: true })
    }
    
    // 将 Blob 转换为 ArrayBuffer
    const arrayBuffer = await audioBlob.arrayBuffer()
    const uint8Array = new Uint8Array(arrayBuffer)
    
    // 保存文件
    const filePath = `${audioDir}/${filename}`
    await writeFile(filePath, uint8Array, { baseDir: BaseDirectory.AppData })
    
    return filePath
  }
  
  // Persist the original compressed recording before starting network work.
  // A late transcript must never replace a note edited during transcription.
  async function saveMobileAudio(blob: Blob, target: Promise<number | null> | null, interrupted = false) {
    const { queueId, startTime } = recordingQueueEntry()
    try {
      if (!blob.size) throw new Error(t('recording.noAudioData'))
      const tagId = await target ?? await getDefaultRecordSaveTagId()
      const model = selectedSttId(useSettingStore.getState())
      addQueue({ queueId, tagId, type: 'recording', progress: t('record.mark.progress.save'), startTime })
      const url = await saveAudioFile(blob)
      const content = t(model ? 'recording.pendingTranscription' : 'recording.pendingModelConfiguration')
      const result = await insertMark({ tagId, type: 'recording', url, content, desc: content.slice(0, 100) })
      const markId = Number(result.lastInsertId)
      if (!markId) throw new Error(t('record.mark.detail.saveFailed'))
      if (interrupted) toast({ title: t('recording.interrupted'), mobile: true })
      await completeRecord({ markId, tagId, typeLabel: t('record.mark.type.recording'), background: interrupted })
      if (!model || model !== selectedSttId(useSettingStore.getState())) return

      useMarkStore.getState().setQueue(queueId, { progress: t('recording.processing') })
      try {
        const text = (await transcribeRecording(blob)).trim()
        if (!text) {
          toast({ title: t('recording.transcriptionEmpty'), mobile: true })
          return
        }
        const latest = await getMarkById(markId)
        if (!latest || latest.deleted || latest.url !== url || latest.content !== content) return
        const saved = await useMarkStore.getState().updateMarkIfCurrent(replaceRecordBodyMarkdown(latest, text), latest)
        if (saved) emitter.emit('record-transcribed', markId)
      } catch (error) {
        toast({
          title: t('recording.pendingTranscription'),
          description: t(`recording.${transcriptionErrorKey(error)}`),
          variant: 'destructive',
        })
      }
    } catch (error) {
      toast({ title: t('recording.error'), description: String(error), variant: 'destructive' })
    } finally {
      removeQueue(queueId)
    }
  }

  // 后台处理识别
  const processTranscription = async (
    audioBlob: Blob,
    queueId: string,
    tagId: number,
  ) => {
    let audioPath = ''
    try {
      // 先验证 Blob 是否有效
      if (!audioBlob || audioBlob.size === 0) {
        throw new Error('音频数据为空')
      }
      
      // 保存音频文件
      audioPath = await saveAudioFile(audioBlob)
      
      // 调用STT API识别
      let transcription = ''
      let failed = false
      try {
        transcription = await transcribeRecording(audioBlob)
      } catch (error) {
        failed = true
        toast({
          title: t('recording.error'),
          description: t(`recording.${transcriptionErrorKey(error)}`),
          variant: 'destructive',
        })
      }
      
      // 无论是否识别成功，都保存记录
      const noContent = !transcription || !transcription.trim()
      const fallbackMessage = getTranscriptionFallbackMessage(sttModel)
      const displayContent = noContent ? (fallbackMessage || (failed ? t('recording.pendingTranscription') : t('recording.noContentDetected'))) : transcription
      
      const result = await insertMark({
        tagId,
        type: 'recording',
        desc: displayContent.substring(0, 100),
        content: displayContent,
        url: audioPath  // 保存音频文件路径
      })
      const markId = Number(result.lastInsertId || 0) || null
      
      // 移除队列
      removeQueue(queueId)

      await completeRecord({
        markId,
        tagId,
        typeLabel: t('record.mark.type.recording'),
      })
      
      // 录制结束后不再显示提示
    } catch (error) {
      console.error('识别失败:', error)
      
      // 移除队列
      removeQueue(queueId)
      
      toast({
        title: t('recording.error'),
        description: error instanceof Error ? error.message : t('recording.transcriptionError'),
        variant: 'destructive'
      })
    } finally {
    }
  }
  
  // 选择音频文件并识别
  const handleFileSelect = async () => {
    try {
      // 移动端使用 HTML5 file input
      if (isMobile) {
        fileInputRef.current?.click()
        return
      }

      // PC端使用 Tauri dialog
      const selected = await open({
        multiple: false,
        filters: [{
          name: 'Audio',
          extensions: ['mp3', 'wav', 'm4a', 'ogg', 'flac', 'aac', 'wma', 'webm']
        }]
      })

      if (!selected) return

      // 读取文件
      const filePath = selected as string
      const fileData = await readFile(filePath)
      
      // 根据文件扩展名确定 MIME 类型
      const extension = filePath.split('.').pop()?.toLowerCase()
      const mimeType = extension === 'wav' ? 'audio/wav' :
                      extension === 'mp3' ? 'audio/mpeg' :
                      extension === 'm4a' ? 'audio/mp4' :
                      extension === 'mp4' ? 'audio/mp4' :
                      extension === 'ogg' ? 'audio/ogg' :
                      extension === 'webm' ? 'audio/webm' :
                      'audio/mpeg'
      
      // 将 Uint8Array 转换为 ArrayBuffer
      const buffer = fileData.buffer.slice(fileData.byteOffset, fileData.byteOffset + fileData.byteLength) as ArrayBuffer
      const audioBlob = new Blob([buffer], { type: mimeType })

      // 创建队列ID
      const { queueId, startTime } = recordingQueueEntry()
      const tagId = await getDefaultRecordSaveTagId()
      
      // 添加到队列中显示识别中的状态
      addQueue({
        queueId,
        tagId,
        type: 'recording',
        progress: t('recording.processing'),
        startTime
      })
      
      // 后台异步识别
      processTranscription(audioBlob, queueId, tagId)
      
    } catch (error) {
      console.error('文件选择失败:', error)
      toast({
        title: t('recording.error'),
        description: error instanceof Error ? error.message : '文件选择失败',
        variant: 'destructive'
      })
    }
  }
  
  // 处理移动端文件选择
  const handleFileInputChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (file) await saveMobileAudio(normalizeAudioFile(file), null)
  }

  // 处理点击事件（单击录音，双击选择文件）
  // 监听快捷键
  useEffect(() => {
    const handleToggleRecording = () => {
      if (useRecordingStore.getState().isRecording) {
        void handleStop()
      } else {
        void handleStart()
      }
    }

    const stopActiveRecording = () => {
      if (useRecordingStore.getState().isRecording) void handleStop()
    }
    emitter.on('toolbar-stop-recording', stopActiveRecording)
    const importAudio = () => fileInputRef.current?.click()
    emitter.on('toolbar-shortcut-audio', importAudio)
    emitter.on('toolbar-shortcut-recording', handleToggleRecording)
    return () => {
      emitter.off('toolbar-stop-recording', stopActiveRecording)
      emitter.off('toolbar-shortcut-audio', importAudio)
      emitter.off('toolbar-shortcut-recording', handleToggleRecording)
    }
  })

  const handleClick = () => {
    const now = Date.now()
    const timeSinceLastClick = now - lastClickTime.current
    
    // 双击判定：300ms内的第二次点击
    if (timeSinceLastClick < 300 && timeSinceLastClick > 0) {
      // 双击：取消单击的延迟执行，直接选择文件
      if (clickTimer.current) {
        clearTimeout(clickTimer.current)
        clickTimer.current = null
      }
      lastClickTime.current = 0 // 重置，避免三连击
      void handleFileSelect()
    } else {
      // 单击：延迟执行，等待可能的第二次点击
      lastClickTime.current = now
      
      // 清除之前的定时器
      if (clickTimer.current) {
        clearTimeout(clickTimer.current)
      }
      
      // 延迟300ms执行单击操作，如果期间有第二次点击则会被取消
      clickTimer.current = setTimeout(() => {
        if (isRecording) {
          void handleStop()
        } else {
          void handleStart()
        }
        clickTimer.current = null
      }, 300)
    }
  }
  
  // 生成tooltip文本
  const getTooltipText = () => {
    if (isRecording) {
      return `${t('recording.recording')} ${formatDuration(recordingDuration)}`
    }
    return `${t('record.mark.type.recording')} (${t('recording.doubleClickToSelectFile')})`
  }

  return (
    <>
      {/* 移动端文件选择 */}
      {isMobile && (
        <input
          ref={fileInputRef}
          type="file"
          accept="audio/*,.mp3,.wav,.m4a,.ogg,.flac,.aac,.wma,.webm"
          onChange={handleFileInputChange}
          className="hidden"
        />
      )}
      
      <Tooltip>
        <TooltipTrigger asChild>
        <Button 
          variant="ghost" 
          size="icon"
          onClick={handleClick}
          aria-label={getTooltipText()}
          className={`relative ${isRecording ? 'text-red-500 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950' : ''}`}
        >
          <Mic className="size-4" />
          {isRecording && (
            <span className="absolute top-1 right-1 flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-red-500 opacity-75"></span>
              <span className="relative inline-flex rounded-full h-2 w-2 bg-red-500"></span>
            </span>
          )}
        </Button>
      </TooltipTrigger>
      <TooltipContent>
        {getTooltipText()}
        {shortcut && <Kbd>{shortcut}</Kbd>}
      </TooltipContent>
      </Tooltip>
    </>
  )
}
