import { writeFileSync } from 'node:fs'
import { openPage } from './edge.mjs'
const [path, out, w = 1920, h = 1080, mobile = 0] = process.argv.slice(2)
const page = await openPage('http://localhost:5380/')
await page.send('Emulation.setDeviceMetricsOverride', { width: +w, height: +h, deviceScaleFactor: +mobile || 1, mobile: !!+mobile })
await page.waitFor(`document.querySelector('#file')?.onchange`)
if (path !== '-') { await page.setFile('#file', path); await page.waitFor(`!document.querySelector('#play').disabled || document.querySelector('#message.error')`) }
await new Promise(r => setTimeout(r, 500))
const { data } = await page.send('Page.captureScreenshot', { format: 'png' })
writeFileSync(out, Buffer.from(data, 'base64'))
console.log(await page.evaluate(`return document.querySelector('#stats').textContent + ' | ' + document.querySelector('#message').textContent`), page.logs.join('\n'))
await page.close(); process.exit()
