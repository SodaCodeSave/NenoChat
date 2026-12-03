import { computed, ref } from 'vue'
import { downsamplePcm, encodeWavPcm16, mergePcmChunks } from '@nenochat/shared'
import {
  base64ToBlob,
  nativeVoiceBridgeAvailable,
  nativeVoiceCancel,
  nativeVoiceStart,
  nativeVoiceStop,
} from '@/platform/voice-recorder'

/**
 * 语音录制：Android App 里走原生 PCM 采集桥（platform/voice-recorder），
 * 桌面端与浏览器用 getUserMedia + WebAudio 采集裸 PCM。
 * 两条路径最后都产出 16kHz 单声道 WAV —— 语音识别接口只吃 wav/mp3。
 */

export interface VoiceRecording {
  file: File
  durationMs: number
}

export type RecorderState = 'idle' | 'recording' | 'processing'

/** 识别接口按 16k 采样即可，降采样后 120 秒也只有 3.8MB */
const TARGET_SAMPLE_RATE = 16_000
const MAX_DURATION_MS = 120_000

export function useVoiceRecorder() {
  const state = ref<RecorderState>('idle')
  const seconds = ref(0)
  const error = ref<string | null>(null)

  let timer: ReturnType<typeof setInterval> | null = null
  let startedAt = 0
  let audioContext: AudioContext | null = null
  let processor: ScriptProcessorNode | null = null
  let sourceNode: MediaStreamAudioSourceNode | null = null
  let stream: MediaStream | null = null
  let chunks: Float32Array[] = []
  let sourceRate = TARGET_SAMPLE_RATE

  const recording = computed(() => state.value === 'recording')

  function startTimer(): void {
    startedAt = Date.now()
    seconds.value = 0
    timer = setInterval(() => {
      seconds.value = Math.floor((Date.now() - startedAt) / 1000)
      // 到上限自动收尾，避免忘记停止一直录下去
      if (Date.now() - startedAt >= MAX_DURATION_MS) void stop()
    }, 250)
  }

  function stopTimer(): void {
    if (timer !== null) {
      clearInterval(timer)
      timer = null
    }
  }

  function cleanupWebRecording(): void {
    processor?.disconnect()
    sourceNode?.disconnect()
    processor = null
    sourceNode = null
    stream?.getTracks().forEach((track) => track.stop())
    stream = null
    const context = audioContext
    audioContext = null
    if (context && context.state !== 'closed') void context.close().catch(() => undefined)
  }

  /** 采集到的 PCM 拼成 16k WAV；采样点为空说明没有真正收到声音 */
  function buildWavFile(): VoiceRecording | null {
    const merged = mergePcmChunks(chunks)
    chunks = []
    if (merged.length === 0) return null
    const pcm = downsamplePcm(merged, sourceRate, TARGET_SAMPLE_RATE)
    const bytes = encodeWavPcm16(pcm, TARGET_SAMPLE_RATE)
    return {
      file: new File([bytes], `voice-${Date.now()}.wav`, { type: 'audio/wav' }),
      durationMs: Math.round((merged.length / sourceRate) * 1000),
    }
  }

  async function start(): Promise<boolean> {
    if (state.value !== 'idle') return false
    error.value = null

    if (nativeVoiceBridgeAvailable()) {
      const result = nativeVoiceStart()
      if (!result.ok) {
        error.value = result.error ?? '无法启动录音'
        return false
      }
      state.value = 'recording'
      startTimer()
      return true
    }

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      error.value = '当前环境不支持语音录制'
      return false
    }
    const AudioContextCtor = window.AudioContext
    if (typeof AudioContextCtor === 'undefined') {
      error.value = '当前环境不支持音频采集'
      return false
    }

    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      })
    } catch {
      error.value = '无法访问麦克风，请检查系统麦克风权限'
      return false
    }

    try {
      const context = new AudioContextCtor()
      await context.resume().catch(() => undefined)
      const source = context.createMediaStreamSource(stream!)
      const node = context.createScriptProcessor(4096, 1, 1)
      // 采集节点必须挂到 destination 才会持续回调，用零增益避免把麦克风回放出来
      const mute = context.createGain()
      mute.gain.value = 0
      chunks = []
      node.onaudioprocess = (event) => {
        const channel = event.inputBuffer.getChannelData(0)
        chunks.push(new Float32Array(channel))
      }
      source.connect(node)
      node.connect(mute)
      mute.connect(context.destination)

      audioContext = context
      sourceNode = source
      processor = node
      sourceRate = context.sampleRate || TARGET_SAMPLE_RATE
    } catch {
      error.value = '无法启动录音'
      cleanupWebRecording()
      return false
    }

    state.value = 'recording'
    startTimer()
    return true
  }

  async function stop(): Promise<VoiceRecording | null> {
    if (state.value !== 'recording') return null
    const elapsed = Date.now() - startedAt
    if (elapsed < 300) {
      await cancel()
      error.value = '说话时间太短了'
      return null
    }
    state.value = 'processing'
    stopTimer()

    if (nativeVoiceBridgeAvailable()) {
      const payload = await nativeVoiceStop()
      state.value = 'idle'
      if (!payload || !payload.base64) {
        error.value = '录音保存失败，请再试一次'
        return null
      }
      const ext = payload.mime.includes('wav') ? 'wav' : payload.mime.includes('mp4') ? 'm4a' : 'webm'
      return {
        file: new File([base64ToBlob(payload.base64, payload.mime)], `voice-${Date.now()}.${ext}`, {
          type: payload.mime,
        }),
        durationMs: payload.durationMs || elapsed,
      }
    }

    const file = buildWavFile()
    cleanupWebRecording()
    state.value = 'idle'
    if (!file) {
      error.value = '没有录到声音，请再试一次'
      return null
    }
    return file
  }

  async function cancel(): Promise<void> {
    if (state.value === 'idle') return
    stopTimer()
    if (nativeVoiceBridgeAvailable()) {
      nativeVoiceCancel()
      state.value = 'idle'
      return
    }
    chunks = []
    cleanupWebRecording()
    state.value = 'idle'
  }

  return { state, recording, seconds, error, start, stop, cancel }
}
