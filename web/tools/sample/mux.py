import os, struct, sys
FPS = int(os.environ.get('FPS', 50))
src, v0, v1, out, count = sys.argv[1:5] + [int(sys.argv[5])]
color = int(sys.argv[6]) if len(sys.argv) > 6 else None
def boxes(b, at=0, end=None):
    end = len(b) if end is None else end
    while at + 8 <= end:
        n, t = struct.unpack('>I4s', b[at:at + 8]); h = 8
        if n == 1: n = struct.unpack('>Q', b[at + 8:at + 16])[0]; h = 16
        yield t, at, h, n
        at += n
def top(path):
    f = open(path, 'rb'); f.seek(0, 2); size = f.tell(); at = 0; r = {}
    while at + 8 <= size:
        f.seek(at); n, t = struct.unpack('>I4s', f.read(8)); h = 8
        if n == 1: n = struct.unpack('>Q', f.read(8))[0]; h = 16
        if n == 0: n = size - at
        r.setdefault(t, (at, n)); at += n
    return f, r
def load(path):
    f, t = top(path); f.seek(t[b'moov'][0]); return f, f.read(t[b'moov'][1]), t
def kids(b, h=8): return [(t, b[a:a + n]) for t, a, _, n in boxes(b, h)]
def box(t, body): return struct.pack('>I4s', len(body) + 8, t) + body
def varint(b, i):
    v = n = 0
    while True:
        c = b[i]; i += 1; v |= (c & 127) << n; n += 7
        if c < 128: return v, i
def enc(v):
    r = b''
    while v > 127: r += bytes([v & 127 | 128]); v >>= 7
    return r + bytes([v])
def fields(b):
    i = 0
    while i < len(b):
        s = i; k, i = varint(b, i)
        if k & 7 == 0: _, i = varint(b, i); yield k, None, b[s:i]
        elif k & 7 == 2: n, i = varint(b, i); yield k, b[i:i + n], b[s:i + n]; i += n
        else: i += 8 if k & 7 == 1 else 4; yield k, None, b[s:i]
def recolor(d, color):
    r = b''
    for k, v, raw in fields(d):
        if k == 18:
            m = b''.join(b'\x22\x02\x08' + bytes([color]) if q == 34 else w for q, _, w in fields(v)); raw = enc(k) + enc(len(m)) + m
        r += raw
    return r
def find(b, *path):
    for p in path: b = next(x for t, x in kids(b) if t == p)
    return b
def table(stbl):
    k = dict(kids(stbl)); z = k[b'stsz'][12:]; same, n = struct.unpack('>II', z[:8])
    sizes = [same] * n if same else list(struct.unpack(f'>{n}I', z[8:8 + 4 * n]))
    co = k.get(b'stco') or k[b'co64']; m = struct.unpack('>I', co[12:16])[0]
    offs = struct.unpack(f'>{m}{"I" if b"stco" in k else "Q"}', co[16:])
    c = k[b'stsc']; e = struct.unpack('>I', c[12:16])[0]; runs = [struct.unpack('>III', c[16 + 12 * i:28 + 12 * i]) for i in range(e)]
    r = []; i = 0
    for ci, o in enumerate(offs):
        per = [x[1] for x in runs if x[0] <= ci + 1][-1]
        for _ in range(per):
            if i < n: r.append((o, sizes[i])); o += sizes[i]; i += 1
    return r, k
f, moov, t = load(src); f.seek(t[b'ftyp'][0]); ftyp = f.read(t[b'ftyp'][1])
videos = [load(v) for v in (v0, v1) if v != '-']
tracks = []; vi = 0
for ty, trak in kids(moov):
    if ty != b'trak': continue
    handler = find(trak, b'mdia', b'hdlr')[16:20]; stbl = find(trak, b'mdia', b'minf', b'stbl'); samples, k = table(stbl)
    entry = k[b'stsd'][20:24]
    if handler == b'vide' and entry in (b'hvc1', b'avc1'):
        vf, vm, _ = videos[vi]; vi += 1
        vt = next(x for a, x in kids(vm) if a == b'trak'); vs, vk = table(find(vt, b'mdia', b'minf', b'stbl'))
        tracks.append((trak, vf, vs[:count], vk[b'stsd'], vk.get(b'stss')))
    elif entry == b'djmd': tracks.append((trak, f, samples[:count], k[b'stsd'], None))
o = open(out, 'wb'); o.write(ftyp); start = o.tell(); o.write(struct.pack('>I4sQ', 1, b'mdat', 0)); places = [[] for _ in tracks]
for i in range(count):
    for ti, (_, sf, ss, _, _) in enumerate(tracks):
        sf.seek(ss[i][0]); d = sf.read(ss[i][1])
        if color is not None and i == 0 and ti == len(videos):
            d = recolor(d, color)
        places[ti].append((o.tell(), len(d))); o.write(d)
end = o.tell()
def full(t, body): return box(t, b'\0\0\0\0' + body)
def rebuild(b, new):
    t = b[4:8]
    if t in (b'trak', b'mdia', b'minf'): return box(t, b''.join(rebuild(x, new) for k, x in kids(b) if k not in (b'edts',)))
    if t == b'stbl': return new
    if t == b'mdhd':
        ts = struct.unpack('>I', b[20:24])[0]; return b[:24] + struct.pack('>I', count * ts // FPS) + b[28:]
    return b
traks = []
for (trak, _, _, stsd, stss), pl in zip(tracks, places):
    ts = struct.unpack('>I', find(trak, b'mdia', b'mdhd')[20:24])[0]
    s = stsd + full(b'stts', struct.pack('>III', 1, count, ts // FPS)) + full(b'stsc', struct.pack('>IIII', 1, 1, 1, 1))
    s += full(b'stsz', struct.pack('>II', 0, count) + b''.join(struct.pack('>I', n) for _, n in pl))
    s += full(b'co64', struct.pack('>I', count) + b''.join(struct.pack('>Q', a) for a, _ in pl))
    if stss:
        keep = [x for x in struct.unpack(f'>{(len(stss) - 16) // 4}I', stss[16:]) if x <= count]
        s += full(b'stss', struct.pack('>I', len(keep)) + b''.join(struct.pack('>I', x) for x in keep))
    traks.append(rebuild(trak, box(b'stbl', s)))
o.write(box(b'moov', next(x for a, x in kids(moov) if a == b'mvhd') + b''.join(traks)))
o.seek(start); o.write(struct.pack('>I4sQ', 1, b'mdat', end - start))
