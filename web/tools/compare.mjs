import { writeFileSync } from 'node:fs'
import { openPage } from './edge.mjs'
const [path, out, frames, color = '709', stab = 'off', W = 1280, H = 720] = process.argv.slice(2)
const page = await openPage('http://localhost:5380/')
await page.waitFor(`document.querySelector('#file')?.onchange`)
await page.evaluate(`document.querySelector('#file').onchange = null; window.m = await import('/src/index.js')`)
await page.setFile('#file', path)
try {
  const info = await page.evaluate(`
    const canvas = document.createElement('canvas'); const file = document.querySelector('#file').files[0]
    const t0 = performance.now()
    window.clip = await m.open(file, canvas, { color: '${color}', stab: '${stab}' })
    const t1 = performance.now()
    clip.device.addEventListener('uncapturederror', e => console.log('GPU ' + e.error.message))
    await clip.render(0, { width: ${W}, height: ${H} }); await clip.device.queue.onSubmittedWorkDone()
    return { open: t1 - t0, first: performance.now() - t0, source: clip.source, ...clip.info }`)
  console.log(JSON.stringify(info))
  const parts = []
  for (const f of frames.split(',').map(Number)) for (const v of [[0, 0, 0, 90], [90, 0, 0, 90], [180, -20, 10, 75], [-90, 35, 0, 120]]) {
    const b64 = await page.evaluate(`
      const t = ${f} / clip.info.fps + 1e-4
      await clip.render(t, { yaw: ${v[0]}, pitch: ${v[1]}, roll: ${v[2]}, fov: ${v[3]} })
      if (clip.frame !== ${f}) console.log('frame ' + clip.frame + ' instead of ${f}')
      const d = (await clip.capture()).data; const o = new Uint8Array(${W * H * 3})
      for (let i = 0, k = 0; i < d.length; i += 4) { o[k++] = d[i]; o[k++] = d[i + 1]; o[k++] = d[i + 2] }
      return await new Promise(r => { const q = new FileReader(); q.onload = () => r(q.result.split(',')[1]); q.readAsDataURL(new Blob([o])) })`)
    parts.push(Buffer.from(b64, 'base64'))
  }
  writeFileSync(out, Buffer.concat(parts))
} catch (e) { console.log('FAILED', e.message) }
console.log(page.logs.join('\n'))
await page.close()
process.exit()
