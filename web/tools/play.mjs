import { openPage } from './edge.mjs'
const page = await openPage('http://localhost:5380/')
await page.waitFor(`document.querySelector('#file')?.onchange`)
await page.evaluate(`document.querySelector('#file').onchange = null; window.m = await import('/src/index.js')`)
await page.setFile('#file', process.argv[2])
try {
  console.log(JSON.stringify(await page.evaluate(`
    const out = {}; const file = document.querySelector('#file').files[0]
    let t = performance.now()
    const clip = await m.open(file, document.createElement('canvas')); out.openMs = performance.now() - t
    await clip.render(0, { width: 1280, height: 720 }); await clip.device.queue.onSubmittedWorkDone(); out.firstMs = performance.now() - t
    out.source = clip.source; out.hardware = clip.info.hardware
    const N = clip.frameCount ?? clip.info.frameCount, fps = clip.info.fps
    out.seeks = []
    for (const f of [N - 1, 3, 4, Math.floor(N / 2), Math.floor(N / 2) - 1, 0]) { t = performance.now(); const ok = await clip.render(f / fps + 1e-4); out.seeks.push([f, clip.frame, ok, Math.round(performance.now() - t)]) }
    const quick = await Promise.all([5, 40, 12, 80, 20].map(f => clip.render(Math.min(f, N - 2) / fps + 1e-4))); out.quick = [quick, clip.frame]
    t = performance.now(); let n = 0; while (n < 200) { clip.look({ yaw: n }); n++ } await clip.device.queue.onSubmittedWorkDone(); out.lookFps = 200000 / (performance.now() - t)
    await clip.render(0); const seen = []; t = performance.now()
    await new Promise((ok, no) => { clip.play({ onFrame: () => seen.push(clip.frame), onEnd: ok, onError: no }); setTimeout(ok, 40000) }); clip.pause()
    out.play = { ms: performance.now() - t, frames: seen.length, of: N, last: seen.at(-1), ordered: seen.every((f, i) => !i || f > seen[i - 1]) }
    t = performance.now(); let k = 0; for (let f = 0; f < N; f++) { if (await clip.render(f / fps + 1e-4)) k++ } await clip.device.queue.onSubmittedWorkDone(); out.everyFrameFps = k * 1000 / (performance.now() - t); out.rendered = k
    out.heapMB = performance.memory?.usedJSHeapSize / 1e6
    clip.close(); clip.close(); return out`)))
} catch (e) { console.log('FAILED', e.message) }
console.log(page.logs.filter(l => !/vite|LensRig/.test(l)).join('\n'))
await page.close(); process.exit()
