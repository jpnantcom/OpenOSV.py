import { open } from './index.js'

const $ = id => document.getElementById(id)
const canvas = $('view')
const controls = ['play', 'seek', 'stab', 'color', 'fov', 'reset'].map($)
let clip = null, view = { yaw: 0, pitch: 0, roll: 0, fov: 90 }, opening = 0
let audio = null, painted = 0, since = 0

const clock = s => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`
const say = (text, error = false) => { $('message').textContent = text; $('message').classList.toggle('error', error) }
const fail = e => { console.error(e); say(e.message, true) }

const place = () => {
  $('seek').value = clip.time
  $('clock').textContent = `${clock(clip.time)} / ${clock(clip.info.duration)}`
}
const fit = () => {
  const box = canvas.parentElement.getBoundingClientRect()
  const scale = Math.min(devicePixelRatio, 2)
  const wide = box.width >= box.height * 0.8
  const ratio = wide ? 16 / 9 : Math.max(9 / 16, box.width / box.height)
  let width = Math.min(box.width, box.height * ratio) * scale
  width = Math.min(width, wide ? 1280 : 720)
  return { width: Math.round(width / 2) * 2, height: Math.round(width / ratio / 2) * 2 }
}
const look = () => clip?.look({ ...view, ...fit() })

const stop = () => {
  clip?.pause()
  audio?.pause()
  $('play').textContent = 'Play'
}

async function load(file) {
  const mine = ++opening
  stop()
  clip?.close()
  clip = null
  if (audio) URL.revokeObjectURL(audio.src)
  audio = null
  controls.forEach(c => { c.disabled = true })
  $('name').textContent = file.name
  $('stats').textContent = ''
  say('Opening...')
  const t0 = performance.now()
  try {
    const next = await open(file, canvas, { color: $('color').value, stab: $('stab').value })
    if (mine !== opening) return next.close()
    clip = next
    view = { yaw: 0, pitch: 0, roll: 0, fov: 90 }
    $('fov').value = 90
    $('seek').max = clip.info.duration
    await clip.render(0, { ...view, ...fit() })
    if (mine !== opening) return
    place()
    say('')
    controls.forEach(c => { c.disabled = false })
    $('stats').textContent = `${clip.info.lensWidth} x ${clip.info.lensHeight} x 2, ${clip.info.fps.toFixed(0)} fps, first picture ${Math.round(performance.now() - t0)} ms`
    const sound = new Audio()
    sound.preload = 'auto'
    sound.oncanplay = () => { if (mine === opening) audio = sound }
    sound.src = URL.createObjectURL(new Blob([file], { type: 'video/mp4' }))
  } catch (e) {
    if (mine === opening) fail(e)
  }
}

$('file').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) load(f) }
document.ondragover = e => e.preventDefault()
document.ondrop = e => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) load(f) }

$('play').onclick = async () => {
  if (clip.playing) return stop()
  $('play').textContent = 'Pause'
  painted = 0
  since = performance.now()
  let time = null
  if (audio && clip.time < clip.info.duration - 0.1) {
    audio.currentTime = clip.time
    const started = await audio.play().then(() => true, () => false)
    if (started) time = () => audio.ended ? clip.info.duration : audio.currentTime
  } else if (audio) {
    audio.currentTime = 0
    await clip.render(0)
    if (await audio.play().then(() => true, () => false)) time = () => audio.ended ? clip.info.duration : audio.currentTime
  }
  clip.play({
    clock: time,
    onFrame: () => {
      place()
      painted++
      const dt = performance.now() - since
      if (dt >= 1000) { $('stats').textContent = `${(painted * 1000 / dt).toFixed(1)} pictures per second`; painted = 0; since += dt }
    },
    onEnd: () => { stop(); place() },
    onError: e => { stop(); fail(e) }
  })
}
$('seek').oninput = () => { stop(); clip.render(Number($('seek').value)).then(ok => { if (ok) place() }, fail) }
$('stab').onchange = () => clip.setStab($('stab').value).catch(e => { $('stab').value = 'off'; clip.setStab('off'); fail(e) })
$('color').onchange = () => clip.setColor($('color').value)
$('fov').oninput = () => { view.fov = Number($('fov').value); look() }
$('reset').onclick = () => { view = { yaw: 0, pitch: 0, roll: 0, fov: 90 }; $('fov').value = 90; look() }

const turn = (dx, dy) => {
  view.yaw = ((view.yaw + dx + 540) % 360) - 180
  view.pitch = Math.max(-90, Math.min(90, view.pitch + dy))
  look()
}
const fingers = new Map()
canvas.onpointerdown = e => { fingers.set(e.pointerId, e); canvas.setPointerCapture(e.pointerId) }
canvas.onpointermove = e => {
  const last = fingers.get(e.pointerId)
  if (!last || !clip) return
  const gap = () => { const [a, b] = [...fingers.values()]; return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) }
  if (fingers.size === 2) {
    const before = gap()
    fingers.set(e.pointerId, e)
    zoom(before / Math.max(1, gap()))
    return
  }
  fingers.set(e.pointerId, e)
  const perPixel = view.fov / canvas.clientWidth
  turn((last.clientX - e.clientX) * perPixel, (e.clientY - last.clientY) * perPixel)
}
canvas.onpointerup = canvas.onpointercancel = e => fingers.delete(e.pointerId)
const zoom = by => { view.fov = Math.max(40, Math.min(150, view.fov * by)); $('fov').value = view.fov; look() }
canvas.onwheel = e => { e.preventDefault(); if (clip) zoom(e.deltaY > 0 ? 1.08 : 0.92) }
canvas.onkeydown = e => {
  const by = { ArrowLeft: [-5, 0], ArrowRight: [5, 0], ArrowUp: [0, 5], ArrowDown: [0, -5] }[e.key]
  if (by && clip) { e.preventDefault(); turn(...by) }
}
new ResizeObserver(() => look()).observe(canvas.parentElement)
