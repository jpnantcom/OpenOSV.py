const AHEAD = 5

export class LensStream {
  constructor(read, track) {
    this.read = read
    this.track = track
    this.count = track.samples
    this.ready = new Map()
    this.next = -1
    this.seen = -1
    this.target = -1
    this.run = 0
    this.waiter = null
    this.pumping = false
    this.decoded = 0
    this.config = {
      codec: track.codec, codedWidth: track.width, codedHeight: track.height, description: track.description,
      optimizeForLatency: true, colorSpace: { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false }
    }
  }

  offset(i) { return this.track.table[i * 4] }
  size(i) { return this.track.table[i * 4 + 1] }
  time(i) { return this.track.table[i * 4 + 2] }
  sync(i) { while (i > 0 && !this.track.table[i * 4 + 3]) i--; return i }

  indexAt(sec) {
    let lo = 0, hi = this.count - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (this.time(mid) <= sec + 1e-6) lo = mid; else hi = mid - 1
    }
    return lo
  }

  async supported() {
    for (const hardwareAcceleration of ['prefer-hardware', 'no-preference']) {
      const r = await VideoDecoder.isConfigSupported({ ...this.config, hardwareAcceleration }).catch(() => null)
      if (r?.supported) { this.config.hardwareAcceleration = hardwareAcceleration; return true }
    }
    return false
  }

  restart(from) {
    this.run++
    const run = this.run
    for (const f of this.ready.values()) f.close()
    this.ready.clear()
    if (this.decoder && this.decoder.state !== 'closed') this.decoder.close()
    this.decoder = new VideoDecoder({
      output: frame => {
        if (run !== this.run) return frame.close()
        const index = Math.round(frame.timestamp / 1000)
        this.seen = index
        this.decoded++
        if (index < this.target) frame.close(); else this.ready.set(index, frame)
        this.settle()
        this.pump()
      },
      error: e => { if (run === this.run) this.fail(e) }
    })
    this.decoder.configure(this.config)
    this.next = from
    this.first = from
    this.seen = from - 1
    this.ended = false
  }

  fail(e) {
    if (e.name === 'DataError' && this.first > 0) {
      this.restart(this.sync(this.first - 1))
      this.pump()
      return
    }
    const w = this.waiter
    this.waiter = null
    this.close()
    w?.reject(['OperationError', 'NotSupportedError', 'EncodingError'].includes(e.name)
      ? new Error(`This browser or device cannot decode this video (${this.track.codec}, ${this.track.width} x ${this.track.height}). The .LRF file next to it is smaller and may open.`)
      : e)
  }

  settle() {
    if (!this.waiter) return
    const frame = this.ready.get(this.target)
    if (!frame) return
    this.ready.delete(this.target)
    const w = this.waiter
    this.waiter = null
    w.resolve(frame)
  }

  get(target) {
    this.waiter?.resolve(null)
    this.waiter = null
    const from = this.sync(target)
    const usable = this.next >= 0 && (this.ready.has(target) || (target > this.seen && from <= Math.max(this.next, this.first)))
    this.target = target
    if (!usable) this.restart(from)
    for (const [i, f] of this.ready) if (i < target) { f.close(); this.ready.delete(i) }
    return new Promise((resolve, reject) => {
      this.waiter = { resolve, reject }
      this.settle()
      this.pump()
    })
  }

  async pump() {
    if (this.pumping) return
    this.pumping = true
    try {
      while (this.next >= 0 && !this.ended && this.next <= this.target + AHEAD && this.next - this.seen <= AHEAD + 3) {
        const run = this.run
        if (this.next >= this.count) {
          this.ended = true
          this.decoder.flush().catch(() => {})
          break
        }
        const i = this.next
        const data = await this.read(this.offset(i), this.size(i))
        if (run !== this.run) continue
        if (data.length < this.size(i)) throw new Error('The file ends in the middle of the video.')
        this.decoder.decode(new EncodedVideoChunk({ type: this.track.table[i * 4 + 3] ? 'key' : 'delta', timestamp: i * 1000, data }))
        this.next++
      }
    } catch (e) {
      this.pumping = false
      this.fail(e)
      return
    }
    this.pumping = false
  }

  close() {
    this.run++
    this.waiter?.resolve(null)
    this.waiter = null
    for (const f of this.ready.values()) f.close()
    this.ready.clear()
    if (this.decoder && this.decoder.state !== 'closed') this.decoder.close()
    this.next = -1
  }
}
