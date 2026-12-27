import { openPage } from './edge.mjs'
const page = await openPage('http://localhost:5380/')
await page.waitFor(`document.querySelector('#file')?.onchange`)
await page.evaluate(`document.querySelector('#file').onchange = null; window.m = await import('/src/index.js')`)
await page.setFile('#file', process.argv[2])
try {
  console.log(JSON.stringify(await page.evaluate(`
    const file = document.querySelector('#file').files[0], canvas = document.querySelector('#view'), out = { first: [] }
    let clip
    for (let i = 0; i < 4; i++) {
      clip?.close(); const t = performance.now()
      clip = await m.open(file, canvas); await clip.render(0, { width: 1280, height: 720 }); await clip.device.queue.onSubmittedWorkDone(); out.first.push(Math.round(performance.now() - t))
    }
    out.source = clip.source; const N = clip.info.frameCount, fps = clip.info.fps
    out.every = []
    for (let i = 0; i < 3; i++) { await clip.render(0); const t = performance.now(); for (let f = 1; f < N; f++) await clip.render(f / fps + 1e-4); await clip.device.queue.onSubmittedWorkDone(); out.every.push(+((N - 1) * 1000 / (performance.now() - t)).toFixed(1)) }
    out.seek = []; for (let i = 0; i < 20; i++) { const t = performance.now(); await clip.render(((i * 97) % N) / fps + 1e-4); await clip.device.queue.onSubmittedWorkDone(); out.seek.push(Math.round(performance.now() - t)) }
    await clip.render(0); let n = 0; const t = performance.now()
    await new Promise((ok, no) => clip.play({ onFrame: () => n++, onEnd: ok, onError: no })); out.play = { shown: n + 1, of: N, seconds: +((performance.now() - t) / 1000).toFixed(2) }
    out.heapMB = +(performance.memory.usedJSHeapSize / 1e6).toFixed(1); window.clip = clip; return out`)))
  if (process.argv[3]) { console.log('hold'); await new Promise(r => setTimeout(r, process.argv[3] * 1000)) }
  await page.evaluate('clip.close()')
} catch (e) { console.log('FAILED', e.message) }
await page.close(); process.exit()
