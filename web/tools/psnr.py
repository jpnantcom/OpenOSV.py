import sys, numpy as np
ref = np.load(sys.argv[1]); web = np.fromfile(sys.argv[2], np.uint8).reshape(ref.shape)
d = np.abs(ref.astype(np.int16) - web.astype(np.int16))
psnr = lambda x: 99.0 if not x.any() else 10 * np.log10(255 ** 2 / np.mean(x.astype(np.float64) ** 2))
for f in range(ref.shape[0]):
    print(f, ' '.join(f'{psnr(d[f, v]):6.2f}' for v in range(ref.shape[1])))
print('all', round(psnr(d), 2), 'max', d.max(), 'equal %', round(100 * np.mean(d == 0), 3), 'over 1 %', round(100 * np.mean(d > 1), 4), 'ref mean', ref.mean().round(1), 'web mean', web.mean().round(1))
if len(sys.argv) > 3:
    from PIL import Image
    f, v = int(sys.argv[4]), int(sys.argv[5])
    Image.fromarray(np.concatenate([ref[f, v], web[f, v], np.clip(d[f, v] * 32, 0, 255).astype(np.uint8)], 1)).save(sys.argv[3])
