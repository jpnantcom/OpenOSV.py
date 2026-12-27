import sys, numpy as np
from PIL import Image, ImageDraw
ref = np.load(sys.argv[1]); web = np.fromfile(sys.argv[2], np.uint8).reshape(ref.shape); frames = sys.argv[4].split(',')
views = ['front, fov 90', 'right, fov 90', 'back, fov 75', 'left up, fov 120']
W, H, T = 480, 270, 22
out = Image.new('RGB', (W * 3 + 20, (H + T) * ref.shape[1]), 'white'); outs = []
for f in range(ref.shape[0]):
    s = out.copy(); draw = ImageDraw.Draw(s)
    for v in range(ref.shape[1]):
        d = np.abs(ref[f, v].astype(np.int16) - web[f, v].astype(np.int16))
        p = 10 * np.log10(255 ** 2 / max(np.mean(d.astype(np.float64) ** 2), 1e-9)); y = v * (H + T)
        for i, (name, a) in enumerate((('native CPU', ref[f, v]), ('WebGPU', web[f, v]), (f'difference x32, max {d.max()}, {p:.2f} dB', np.clip(d * 32, 0, 255).astype(np.uint8)))):
            s.paste(Image.fromarray(a).resize((W, H), Image.BOX), (i * (W + 10), y + T))
            draw.text((i * (W + 10) + 4, y + 5), f'frame {frames[f]}, {views[v]}: {name}', fill='black')
    s.save(f'{sys.argv[3]}-{frames[f]}.png')
