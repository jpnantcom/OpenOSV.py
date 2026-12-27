const HEAD = 16

const boxAt = async (read, offset, size) => {
  const b = await read(offset, HEAD)
  if (b.length < 8) return null
  const v = new DataView(b.buffer, b.byteOffset, b.length)
  let length = v.getUint32(0)
  const type = String.fromCharCode(b[4], b[5], b[6], b[7])
  if (length === 1) {
    if (b.length < 16) return null
    length = Number(v.getBigUint64(8))
  }
  if (length === 0) length = size - offset
  return { type, offset, length }
}

export async function openMovie(osv, read, size) {
  if (size < 8) throw new Error('The file is empty or too short.')
  const boxes = []
  for (let at = 0; at + 8 <= size;) {
    const box = await boxAt(read, at, size)
    if (!box || box.length < 8 || !/^[\x20-\x7e\xa9]{4}$/.test(box.type)) break
    if (boxes.length === 0 && box.type !== 'ftyp') throw new Error('This is not an OSV, LRF or MP4 file.')
    boxes.push(box)
    at += box.length
  }
  const ftyp = boxes.find(b => b.type === 'ftyp')
  const moov = boxes.find(b => b.type === 'moov')
  if (!ftyp) throw new Error('This is not an OSV, LRF or MP4 file.')
  if (!moov || moov.offset + moov.length > size) throw new Error('The file ends before its index was written. The recording is incomplete.')
  if (moov.length > 256 * 1024 * 1024) throw new Error('The file index is too large.')
  const parts = [await read(ftyp.offset, ftyp.length), await read(moov.offset, moov.length)]
  const head = new Uint8Array(parts[0].length + parts[1].length)
  head.set(parts[0])
  head.set(parts[1], parts[0].length)

  const withBytes = (bytes, fn) => {
    const ptr = osv._malloc(bytes.length)
    osv.HEAPU8.set(bytes, ptr)
    try { return fn(ptr, bytes.length) } finally { osv._free(ptr) }
  }
  const withText = (text, fn) => {
    const ptr = osv.stringToNewUTF8(text)
    try { return fn(ptr) } finally { osv._free(ptr) }
  }
  const text = () => osv.UTF8ToString(osv._osvweb_text())
  const check = code => { if (code < 0) throw new Error(text()) }

  let clip = withBytes(head, (p, n) => osv._osvweb_open(p, n))
  if (!clip) throw new Error(text())
  const close = () => { if (clip) osv._osvweb_close(clip); clip = 0 }
  try {
    osv._osvweb_tracks(clip)
    const tracks = JSON.parse(text())
    const table = id => {
      const count = tracks.find(t => t.id === id).samples
      const p = osv._osvweb_sample_table(clip, id) >> 3
      return osv.HEAPF64.slice(p, p + count * 4)
    }
    const put = async (id, index, offset, length) => {
      const bytes = await read(offset, length)
      if (bytes.length < length) throw new Error('The file is incomplete: camera data is missing.')
      withBytes(bytes, (p, n) => osv._osvweb_put_sample(clip, id, index, p, n))
    }
    const meta = tracks.filter(t => t.kind === 'Djmd' && t.samples > 0)
    if (!meta.length) throw new Error('This file has no 360 camera data.')
    for (const t of meta) {
      const s = table(t.id)
      await put(t.id, 0, s[0], s[1])
    }
    check(osv._osvweb_setup(clip))
    const info = JSON.parse(text())
    const ids = info.sideBySide ? [info.slaveTrack] : [info.slaveTrack, info.masterTrack]
    const video = ids.map(id => {
      const t = tracks.find(x => x.id === id)
      const p = osv._osvweb_description(clip, id)
      return { ...t, description: osv.HEAPU8.slice(p, p + osv._osvweb_description_size(clip)), table: table(id) }
    })
    let metaLoaded = false
    const loadMeta = async () => {
      if (metaLoaded) return
      const s = table(info.metaTrack)
      for (let i = 0; i < s.length / 4; i += 64) {
        const batch = []
        for (let k = i; k < Math.min(i + 64, s.length / 4); k++) if (s[k * 4] + s[k * 4 + 1] <= size) batch.push(put(info.metaTrack, k, s[k * 4], s[k * 4 + 1]))
        await Promise.all(batch)
      }
      metaLoaded = true
    }
    return {
      info, tracks, video, close,
      frameCount: Math.min(...video.map(v => v.samples)),
      setColor: name => check(withText(name, p => osv._osvweb_color(clip, p))),
      setStab: async name => {
        if (name !== 'off') await loadMeta()
        check(withText(name, p => osv._osvweb_stab(clip, p)))
      },
      params: (frame, w, h, yaw, pitch, roll, fov) => {
        const p = osv._osvweb_params(clip, frame, w, h, yaw, pitch, roll, fov)
        if (!p) throw new Error(text())
        return osv.HEAPU8.subarray(p, p + info.paramsSize)
      }
    }
  } catch (e) {
    close()
    throw e
  }
}
