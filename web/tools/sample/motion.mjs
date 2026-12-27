import { open } from 'node:fs/promises'
import { writeFileSync } from 'node:fs'
import createOsv from '../../wasm/osv.js'
import { openMovie } from '../../src/movie.js'
const [path, out, count] = process.argv.slice(2)
const fh = await open(path)
const clip = await openMovie(await createOsv(), async (o, n) => { const b = new Uint8Array(n); await fh.read(b, 0, n, o); return b }, (await fh.stat()).size)
clip.setColor('709')
const params = i => new Float32Array(clip.params(i, 64, 64, 0, 0, 0, 90).slice().buffer)
const mul = (a, b) => [0, 1, 2].flatMap(r => [0, 1, 2].map(c => a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c]))
const flip = a => [0, 3, 6, 1, 4, 7, 2, 5, 8].map(i => a[i])
const first = params(0)
const data = []
for (let l = 0; l < 2; l++) { const o = 18 + l * 92; data.push(...first.slice(o, o + 18), clip.info.lensWidth, 0) }
await clip.setStab('horizon')
const level = [...params(0).slice(9, 18)]
await clip.setStab('full')
const base = [...params(0).slice(9, 18)]
const turn = mul(flip(base), level)
for (let i = 0; i < Number(count); i++) data.push(...mul([...params(i).slice(9, 18)], turn))
writeFileSync(out, new Float32Array(data))
clip.close(); await fh.close()
