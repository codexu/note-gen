// Keep the first request short even when a gateway buffers the entire response.
// Larger follow-up requests reduce the number of calls against the minute limit.
export function* speechSegments(text: string, limit: number) {
  const chars = Array.from(text)
  let offset = 0
  for (const target of [48, 160, 360, 640, Infinity]) {
    const size = Math.min(limit, target)
    while (offset < chars.length) {
      let end = Math.min(offset + size, chars.length)
      if (end < chars.length) {
        const min = offset + Math.floor(size / 3)
        for (const boundary of [/[。！？!?；;\n.]/, /[，,、：:\s]/]) {
          let cursor = end
          while (cursor > min && !boundary.test(chars[cursor - 1])) cursor--
          if (cursor > min) {
            end = cursor
            break
          }
        }
      }
      const part = chars.slice(offset, end).join('')
      offset = end
      if (part.trim()) yield part
      if (target !== Infinity) break
    }
  }
}

export class SpeechPlayer {
  private readonly context = new AudioContext()
  private endTime = 0
  private pendingByte?: number
  private closed = false
  private last = Promise.resolve()
  private readonly releases = new Set<() => void>()
  private started = false

  constructor(private onPlayingChange?: (playing: boolean) => void) {
    if (this.context.state === 'suspended') void this.context.resume().catch(() => this.stop())
  }

  getIsPlaying() {
    return this.started && !this.closed
  }

  private schedule(buffer: AudioBuffer) {
    if (this.closed) throw new Error('Speech player closed')
    const source = this.context.createBufferSource()
    source.buffer = buffer
    source.connect(this.context.destination)
    const start = Math.max(this.context.currentTime + 0.015, this.endTime)
    source.start(start)
    this.endTime = start + buffer.duration
    this.last = new Promise<void>(resolve => {
      this.releases.add(resolve)
      source.onended = () => {
        this.releases.delete(resolve)
        source.disconnect()
        resolve()
      }
    })
    if (!this.started) {
      this.started = true
      this.onPlayingChange?.(true)
    }
  }

  // PCM16 little-endian, mono, 24 kHz. HTTP boundaries may split a sample.
  appendPcm(bytes: Uint8Array) {
    if (this.pendingByte !== undefined) {
      const joined = new Uint8Array(bytes.length + 1)
      joined[0] = this.pendingByte
      joined.set(bytes, 1)
      bytes = joined
    }
    this.pendingByte = bytes.length % 2 ? bytes[bytes.length - 1] : undefined
    const samples = Math.floor(bytes.length / 2)
    if (!samples) return
    const buffer = this.context.createBuffer(1, samples, 24000)
    const channel = buffer.getChannelData(0)
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    for (let i = 0; i < samples; i++) channel[i] = view.getInt16(i * 2, true) / 32768
    this.schedule(buffer)
  }

  async appendFile(bytes: ArrayBuffer) {
    this.schedule(await this.context.decodeAudioData(bytes.slice(0)))
  }

  drain() {
    return this.last
  }

  stop() {
    if (this.closed) return
    this.closed = true
    for (const release of this.releases) release()
    this.releases.clear()
    void this.context.close().catch(() => {})
    this.onPlayingChange?.(false)
  }
}
