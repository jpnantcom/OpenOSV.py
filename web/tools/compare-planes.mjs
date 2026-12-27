import { writeFileSync } from 'node:fs'
import { openPage } from './edge.mjs'
const [path, raw, out, frames, color = '709', stab = 'off', W = 1280, H = 720] = process.argv.slice(2)
const page = await openPage('http://localhost:5380/')
await page.waitFor(`document.querySelector('#file')?.onchange`)
await page.evaluate(`document.querySelector('#file').onchange = null`)
await page.setFile('#file', path)
const parts = []
try {
  console.log(JSON.stringify(await page.evaluate(`
    const { openMovie } = await import('/src/movie.js'); const { createRenderer } = await import('/src/renderer.js')
    const osv = await (await import('/wasm/osv.js')).default()
    const file = document.querySelector('#file').files[0]
    window.movie = await openMovie(osv, async (o, n) => new Uint8Array(await file.slice(o, o + n).arrayBuffer()), file.size)
    movie.setColor('${color}'); await movie.setStab('${stab}')
    window.r = await createRenderer(); r.device.addEventListener('uncapturederror', e => console.log('GPU ' + e.error.message))
    return movie.info`)))
  for (const f of frames.split(',').map(Number)) {
    console.log(f, await page.evaluate(`
      const w = movie.info.lensWidth, h = movie.info.lensHeight
      const frames = await Promise.all([0, 1].map(async l => new VideoFrame(await (await fetch('${raw}/' + l + '_${f}.yuv')).arrayBuffer(), { format: 'I420P10', codedWidth: w, codedHeight: h, timestamp: 0, colorSpace: { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false } })))
      const t = performance.now(); const s = await r.setFrames(frames, false); await r.device.queue.onSubmittedWorkDone(); return s + ' upload ' + (performance.now() - t).toFixed(1) + ' ms'`))
    for (const v of [[0, 0, 0, 90], [90, 0, 0, 90], [180, -20, 10, 75], [-90, 35, 0, 120]]) {
      const b64 = await page.evaluate(`
        const d = (await r.capture(movie.params(${f}, ${W}, ${H}, ${v}), ${W}, ${H})).data; const o = new Uint8Array(${W * H * 3})
        for (let i = 0, k = 0; i < d.length; i += 4) { o[k++] = d[i]; o[k++] = d[i + 1]; o[k++] = d[i + 2] }
        return await new Promise(r => { const q = new FileReader(); q.onload = () => r(q.result.split(',')[1]); q.readAsDataURL(new Blob([o])) })`)
      parts.push(Buffer.from(b64, 'base64'))
    }
  }
  await page.evaluate('r.destroy(); movie.close()')
  writeFileSync(out, Buffer.concat(parts))
} catch (e) { console.log('FAILED', e.message) }
console.log(page.logs.filter(l => !l.includes('vite')).join('\n'))
await page.close()
process.exit()
