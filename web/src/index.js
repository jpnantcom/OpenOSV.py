import createOsv from '../wasm/osv.js'
import { openMovie } from './movie.js'
import { createRenderer } from './renderer.js'
import { LensStream } from './stream.js'

let engine
const VIEW = { yaw: 0, pitch: 0, roll: 0, fov: 90, width: 1280, height: 720 }

export async function open(file, canvas, { color = '709', stab = 'off' } = {}) {
  if (!('VideoDecoder' in globalThis)) throw new Error('This browser cannot decode video for editing (no WebCodecs).')
  engine ??= createOsv()
  const read = async (offset, length) => new Uint8Array(await file.slice(offset, offset + length).arrayBuffer())
  const movie = await openMovie(await engine, read, file.size)
  const streams = movie.video.map(track => new LensStream(read, track))
  let renderer
  try {
    if (!(await streams[0].supported())) {
      throw new Error(`This browser or device cannot decode this video (${movie.video[0].codec}, ${movie.video[0].width} x ${movie.video[0].height}). The .LRF file next to it is smaller and may open.`)
    }
    streams.forEach(s => { s.config.hardwareAcceleration = streams[0].config.hardwareAcceleration })
    movie.setColor(color)
    await movie.setStab(stab)
    renderer = await createRenderer()
    renderer.attach(canvas)
  } catch (e) {
    streams.forEach(s => s.close())
    renderer?.destroy()
    movie.close()
    throw e
  }

  const lead = streams[0]
  const duration = lead.time(movie.frameCount - 1) + 1 / movie.info.fps
  let shown = -1, token = 0, closed = false, playing = 0, source = null
  let view = { ...VIEW }

  const paint = () => {
    if (closed || shown < 0) return false
    return renderer.draw(movie.params(shown, view.width, view.height, view.yaw, view.pitch, view.roll, view.fov), view.width, view.height)
  }

  const show = async index => {
    const mine = ++token
    if (index !== shown) {
      const got = await Promise.allSettled(streams.map(s => s.get(index)))
      const frames = got.map(g => g.value ?? null)
      const bad = got.find(g => g.status === 'rejected')
      if (bad) {
        frames.forEach(f => f?.close())
        throw bad.reason
      }
      if (mine !== token || closed || frames.includes(null)) {
        frames.forEach(f => f?.close())
        return false
      }
      source = await renderer.setFrames(frames, movie.info.sideBySide)
      shown = index
    }
    return paint()
  }

  const indexAt = sec => Math.min(movie.frameCount - 1, lead.indexAt(Math.max(0, sec)))

  const clip = {
    info: { ...movie.info, duration, frameCount: movie.frameCount, codec: movie.video[0].codec, hardware: lead.config.hardwareAcceleration === 'prefer-hardware' },
    get source() { return source },
    get frame() { return shown },
    get time() { return shown < 0 ? 0 : lead.time(shown) },
    get playing() { return playing !== 0 },
    device: renderer.device,
    render(timeSec, next = {}) {
      view = { ...view, ...next }
      return show(indexAt(timeSec))
    },
    look(next) {
      view = { ...view, ...next }
      return paint()
    },
    capture(next = {}) {
      if (closed || shown < 0) throw new Error('No picture to capture.')
      const v = { ...view, ...next }
      return renderer.capture(movie.params(shown, v.width, v.height, v.yaw, v.pitch, v.roll, v.fov), v.width, v.height)
    },
    setColor(name) { movie.setColor(name); return paint() },
    async setStab(name) { await movie.setStab(name); return paint() },
    play({ onFrame = () => {}, onEnd = () => {}, onError = () => {}, clock = null } = {}) {
      clip.pause()
      const run = ++clip.runs
      playing = run
      const startAt = clip.time >= duration - 1.5 / movie.info.fps ? 0 : clip.time
      const t0 = performance.now()
      const now = clock ?? (() => startAt + (performance.now() - t0) / 1000)
      const step = async () => {
        while (playing === run) {
          const t = now()
          const index = indexAt(t)
          if (index !== shown) {
            if (await show(index)) onFrame(clip.time)
          }
          if (playing === run && t >= duration) { playing = 0; onEnd(); return }
          await new Promise(requestAnimationFrame)
        }
      }
      step().catch(e => { playing = 0; onError(e) })
    },
    runs: 0,
    pause() { playing = 0 },
    close() {
      if (closed) return
      closed = true
      playing = 0
      token++
      streams.forEach(s => s.close())
      renderer.destroy()
      movie.close()
    }
  }
  return clip
}
