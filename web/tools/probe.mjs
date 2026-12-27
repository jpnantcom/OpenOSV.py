import { open } from 'node:fs/promises'
import createOsv from '../wasm/osv.js'
import { openMovie } from '../src/movie.js'
const fh = await open(process.argv[2])
const size = (await fh.stat()).size
let reads = 0
const read = async (o, n) => { reads++; const b = new Uint8Array(n); const r = await fh.read(b, 0, n, o); return b.subarray(0, r.bytesRead) }
const t0 = performance.now()
const clip = await openMovie(await createOsv(), read, size)
console.log(JSON.stringify({ info: clip.info, tracks: clip.tracks, video: clip.video.map(v => ({ ...v, description: v.description.length, table: v.table.length })) }, null, 1))
console.log('open ms', performance.now() - t0, 'reads', reads)
clip.setColor('709')
const p = new Float32Array(clip.params(0, 1280, 720, 0, 0, 0, 90).slice().buffer)
console.log(p.slice(0, 40))
const t1 = performance.now()
for (const s of ['off', 'horizon', 'smooth']) { await clip.setStab(s); console.log(s, performance.now() - t1, 'reads', reads, new Float32Array(clip.params(5, 1280, 720, 0, 0, 0, 90).slice().buffer).slice(9, 18)) }
clip.close()
await fh.close()
