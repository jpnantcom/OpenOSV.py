const base = `http://127.0.0.1:${process.env.CDP_PORT ?? 9380}`
export async function openPage(url) {
  const target = await (await fetch(`${base}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })).json()
  const ws = new WebSocket(target.webSocketDebuggerUrl.replace(/\/\/[^/]+/, `//127.0.0.1:${process.env.CDP_PORT ?? 9380}`))
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no })
  let id = 0
  const pending = new Map()
  const listeners = []
  ws.onmessage = m => {
    const d = JSON.parse(m.data)
    if (d.id) { const p = pending.get(d.id); pending.delete(d.id); d.error ? p.no(new Error(d.error.message)) : p.ok(d.result) }
    else listeners.forEach(f => f(d))
  }
  const send = (method, params = {}) => new Promise((ok, no) => { pending.set(++id, { ok, no }); ws.send(JSON.stringify({ id, method, params })) })
  await send('Runtime.enable'); await send('Page.enable'); await send('DOM.enable')
  const logs = []
  listeners.push(d => {
    if (d.method === 'Runtime.consoleAPICalled') logs.push(d.params.args.map(a => a.value ?? a.description).join(' '))
    if (d.method === 'Runtime.exceptionThrown') logs.push('EXC ' + (d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text))
  })
  const evaluate = async expression => {
    const r = await send('Runtime.evaluate', { expression: `(async()=>{${expression}})()`, awaitPromise: true, returnByValue: true, userGesture: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
    return r.result.value
  }
  const waitFor = async (expression, ms = 30000) => {
    for (const end = Date.now() + ms; Date.now() < end;) { if (await evaluate(`return !!(${expression})`)) return; await new Promise(r => setTimeout(r, 100)) }
    throw new Error('timeout: ' + expression)
  }
  const setFile = async (selector, path) => {
    const { root } = await send('DOM.getDocument')
    const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector })
    await send('DOM.setFileInputFiles', { nodeId, files: [path] })
  }
  const close = async () => { await fetch(`${base}/json/close/${target.id}`); ws.close() }
  return { send, evaluate, waitFor, setFile, logs, listeners, close }
}
