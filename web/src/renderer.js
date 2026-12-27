import { shaderFor } from './shader.js'

const PLANAR = {
  I420: { interleaved: false, scale: '4.0', bytes: 1, formats: ['r8uint', 'r8uint', 'r8uint'] },
  NV12: { interleaved: true, scale: '4.0', bytes: 1, formats: ['r8uint', 'rg8uint'] },
  I420P10: { interleaved: false, scale: '1.0', bytes: 2, formats: ['r16uint', 'r16uint', 'r16uint'] }
}

let gpu = null

const connect = async () => {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' })
  if (!adapter) throw new Error('This browser has no WebGPU.')
  const device = await adapter.requestDevice()
  device.lost.then(() => { gpu = null })
  return { device, pipelines: new Map() }
}

export async function createRenderer() {
  gpu ??= connect().catch(e => { gpu = null; throw e })
  const { device, pipelines } = await gpu
  const paramsBuffer = device.createBuffer({ size: 3312, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST })
  let context = null, canvas = null
  let held = null

  const pipelineFor = key => {
    const name = JSON.stringify(key)
    if (!pipelines.has(name)) {
      const module = device.createShaderModule({ code: shaderFor(key) })
      pipelines.set(name, device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'main' } }))
    }
    return pipelines.get(name)
  }

  const attach = target => {
    canvas = target
    context = canvas.getContext('webgpu')
    context.configure({ device, format: 'rgba8unorm', usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC, alphaMode: 'opaque' })
  }

  const release = () => {
    if (!held) return
    held.frames.forEach(f => f.close())
    held.textures.flat().forEach(t => t.destroy())
    held = null
  }

  const setFrames = (frames, sideBySide) => load(frames, sideBySide).catch(e => {
    frames.forEach(f => f.close())
    throw e
  })

  const load = async (frames, sideBySide) => {
    const format = frames[0].format
    const planar = PLANAR[format]
    if (!planar) {
      const pipeline = await pipelineFor({ source: 'external', sideBySide, gamma22: frames[0].colorSpace.transfer === null })
      release()
      held = { frames, textures: [], pipeline }
      return 'external'
    }
    const pipeline = await pipelineFor({ source: 'planes', sideBySide, interleaved: planar.interleaved, scale: planar.scale })
    const textures = await Promise.all(frames.map(async frame => {
      const data = new Uint8Array(frame.allocationSize())
      const layout = await frame.copyTo(data)
      const { width, height } = frame.visibleRect
      return planar.formats.map((texel, i) => {
        const size = i === 0 ? [width, height] : [(width + 1) >> 1, (height + 1) >> 1]
        const texture = device.createTexture({ size, format: texel, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST })
        device.queue.writeTexture({ texture }, data, { offset: layout[i].offset, bytesPerRow: layout[i].stride }, size)
        return texture
      })
    }))
    frames.forEach(f => f.close())
    release()
    held = { frames: [], textures, pipeline }
    return format
  }

  const shade = (encoder, params, width, height, target) => {
    device.queue.writeBuffer(paramsBuffer, 0, params)
    const entries = [
      { binding: 0, resource: { buffer: paramsBuffer } },
      { binding: 1, resource: target.createView() }
    ]
    held.frames.forEach((frame, i) => entries.push({ binding: 2 + i, resource: device.importExternalTexture({ source: frame }) }))
    held.textures.forEach((planes, i) => planes.forEach((t, k) => entries.push({ binding: 2 + i * 3 + k, resource: t.createView() })))
    const pass = encoder.beginComputePass()
    pass.setPipeline(held.pipeline)
    pass.setBindGroup(0, device.createBindGroup({ layout: held.pipeline.getBindGroupLayout(0), entries }))
    pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8))
    pass.end()
  }

  const draw = (params, width, height) => {
    if (!held || !context) return false
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height }
    const encoder = device.createCommandEncoder()
    shade(encoder, params, width, height, context.getCurrentTexture())
    device.queue.submit([encoder.finish()])
    return true
  }

  const capture = async (params, width, height) => {
    const texture = device.createTexture({ size: [width, height], format: 'rgba8unorm', usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC })
    const stride = Math.ceil(width / 64) * 256
    const buffer = device.createBuffer({ size: stride * height, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })
    const encoder = device.createCommandEncoder()
    shade(encoder, params, width, height, texture)
    encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow: stride }, [width, height])
    device.queue.submit([encoder.finish()])
    await buffer.mapAsync(GPUMapMode.READ)
    const from = new Uint8Array(buffer.getMappedRange())
    const image = new ImageData(width, height)
    for (let y = 0; y < height; y++) image.data.set(from.subarray(y * stride, y * stride + width * 4), y * width * 4)
    buffer.destroy()
    texture.destroy()
    return image
  }

  return { device, attach, setFrames, draw, capture, release, destroy: () => { release(); context?.unconfigure(); paramsBuffer.destroy() } }
}
