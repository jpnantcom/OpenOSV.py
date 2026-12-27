# OpenOSV in the browser

DJI Osmo 360 `.OSV` and `.LRF` files opened, reframed and played in a web page. No server work, no upload. Checked 2026-12-28.

## Answer

Possible, and it plays the original `.OSV` in real time in Edge. The parser, camera geometry, steady modes and colour set-up of OpenOSV run as WASM. Its pixel kernel runs as a WebGPU compute shader. With the same decoded pixels the picture matches the native CPU renderer to 1 step of 255 (63 dB). With Edge's own decoder the `.LRF` gives the same 63 dB and the `.OSV` 53 dB, see Parity.

| Question | Answer | Measured |
| --- | --- | --- |
| Can the C++ parser run as WASM? | Yes, without FFmpeg, OpenCL or threads | `osv.wasm` 591 KB, 238 KB gzip. A 2.7 GB clip opens in 72 ms with 10 small reads (Node) |
| Must the whole file be read? | No | Index first, then only the wanted samples, by `Blob.slice` |
| Can the kernel run in WebGPU? | Yes, ported by hand to WGSL | See Parity |
| Can the browser decode the `.LRF`? | Yes, H.264 | Tested in Edge, hardware and software |
| Can the browser decode the `.OSV`? | Yes, two HEVC Main 10 streams of 3840x3840 at 50 fps. Needs a hardware decoder | Tested in Edge on an RTX 4070 Ti |

## How it works

1. `src/movie.js` reads the `moov` box and gives it to WASM (`native/web.cpp`). Metadata samples are passed in when needed.
2. `src/stream.js` decodes one lens stream with WebCodecs, from the nearest sync sample. It reads 5 frames ahead and closes every frame. `.OSV` has 2 streams, `.LRF` has both lenses side by side in 1.
3. `src/renderer.js` uploads the frames. `src/shader.js` samples both lenses, blends, applies colour and writes to the canvas. The native parameter struct `OsvRenderParams` (3,312 bytes) is used unchanged as a storage buffer.

Frame input has two paths:
- Planar (`copyTo`, 8 or 10 bit): used when the frame has a readable format. Edge gives this for the `.LRF`. For 3840x3840 x 2 at 10 bit it is too slow (105 to 520 ms per pair).
- External texture: used when the frame has no readable format. Edge gives this for the `.OSV`. No copy.

On Windows the graphics driver has already changed these `.OSV` frames before the page gets them: 10-bit YUV became 8-bit RGB with gamma 2.2, and chroma was interpolated. The browser then converts gamma 2.2 to sRGB. The frame reports this as `colorSpace.transfer === null`. For such frames the shader undoes the conversion, and averages 2x2 pixels to get chroma back. This raised the match from 42 to 53 dB. The lost 2 bits cannot be recovered.

## API

```js
import { open } from './src/index.js'
const clip = await open(file, canvas, { color: '709', stab: 'off' })
await clip.render(timeSec, { yaw, pitch, roll, fov, width, height })
```

| Member | Use |
| --- | --- |
| `info` | camera, mode, colour mode, lens size, fps, bit depth, duration, frame count, codec, hardware |
| `render(timeSec, view)` | Show the frame at a time. Resolves `false` if a newer call replaced it |
| `look(view)` | Redraw the current frame from another direction, no decode |
| `play({ onFrame, onEnd, onError, clock })`, `pause()` | Frames follow the clock, late frames are skipped |
| `setColor(name)` | `709`, `pq`, `hlg`, `linear`, `dlogm` |
| `setStab(name)` | `off`, `horizon`, `full`, `smooth`, `smooth-horizon`. The first use reads the motion data of the whole clip |
| `capture(view)` | Pixels as RGBA, for tests |
| `close()` | Frees decoders, GPU and WASM memory |

## Parity with the native CPU renderer

Reference: `python/osvpy.py` of OpenOSV, `device='cpu'`. Views: front 90, right 90, back 75 with pitch and roll, left 120 with pitch.

| Input | Frames x views | Size | PSNR | Largest difference | Equal values |
| --- | --- | --- | --- | --- | --- |
| Camera `.LRF`, decoded by Edge | 5 x 4 | 1280x720 | 63.35 dB | 1 | 96.99 % |
| Generated `.LRF`, decoded by Edge, `full` | 5 x 4 | 1280x720 | 63.11 dB | 1 | 96.83 % |
| Generated `.LRF`, 14 colour and steady combinations | 2 x 4 each | 640x360 | 62.85 to 64.5 dB | 1 | |
| Camera `.OSV`, 10 bit, **decoded by native FFmpeg** | 5 x 4 | 1280x720 | 62.91 dB | 1 | 96.67 % |
| Generated `.OSV`, 10 bit, **decoded by native FFmpeg** | 5 x 4 | 1280x720 | 63.01 dB | 1 | 96.75 % |
| Camera `.OSV`, decoded by Edge | 5 x 4 | 1280x720 | 53.05 dB | 30 | 78.94 % |
| Generated `.OSV`, decoded by Edge | 5 x 4 | 1280x720 | 52.93 dB | 26 | 76.84 % |
| Generated `.OSV`, 6 colour and steady combinations, decoded by Edge | 2 x 4 each | 640x360 | 49.6 to 56.0 dB | 70 | 67.5 to 85.3 % |

Why they differ:
- 63 dB rows: no value differs by more than 1. The differences are scattered and fit float rounding at the last 8-bit step. No shift, no seam error, no colour cast.
- `.OSV` decoded by Edge: the driver conversion described above. 0.6 % (generated) and 1.6 % (real) of values differ by more than 1. The large ones sit on sharp edges between strong colours, where chroma was interpolated. HLG input has the largest error (70), because its curve is steep. Smooth gradients in D-Log M can show slight banding, since 8 bits are left.

## Left out

`osvpy` does not use these either, so the parity above is against a renderer without them. Their cost in picture quality was not measured.

| Native feature | Effect of leaving it out |
| --- | --- |
| Seam search, parallax warp, optical flow, carved seam | Near objects double or break at the seam between the lenses. OpenOSV documents a parallax of 1.9 degrees at 0.75 m and 0.5 degrees at 3 m. Far scenes are not affected |
| Exposure and colour matching between lenses | A visible step at the seam when the two lenses are exposed differently |
| Lens shading, flare removal, sky seam fix | Darker rim, sun ghosts and sky bands stay |
| Sharpening and smoothing extras | Plain sampling only |
| Export to a file | Not built |
| Sound | Not in the module. The test page plays the file's own sound and uses it as the clock |

## Browsers

Only headless Edge 159 on Windows 11 with an RTX 4070 Ti was tested. The rest is expected from documentation.

| Browser | WebGPU | `.LRF` | `.OSV` |
| --- | --- | --- | --- |
| Edge, Chrome on Windows | Yes | **Tested in Edge**, works | **Tested in Edge**, works. Needs a hardware HEVC decoder |
| Safari 26, macOS, iPadOS, iOS | Yes, from version 26 | Expected | Possible, HEVC is common on Apple devices. Two 3840x3840 streams on a phone are doubtful |
| Chrome on Android 12+ | Yes, from 121 on Qualcomm and ARM GPUs | Expected | Doubtful, same reason |
| Firefox on Windows and Apple silicon Macs | Yes, from 141 and 145 | Expected | Unknown |
| Firefox on Android | No | No | No |

No phone was tested. If a codec is refused the page says so and points to the `.LRF`.
Sources: [web.dev on WebGPU support](https://web.dev/blog/webgpu-supported-major-browsers), [HEVC registration of WebCodecs, support is optional](https://www.w3.org/TR/webcodecs-hevc-codec-registration/).

## Speed

Edge 159, RTX 4070 Ti, picture 1280x720, generated 5 second clips, no other test on the card.

| | `.OSV` (2 x 3840x3840, 50 fps) | `.LRF` (2048x1024, 25 fps) |
| --- | --- | --- |
| Every frame decoded and drawn | 178 fps | 207 fps |
| Playback at normal speed | 249 of 249 frames shown | 125 of 125 frames shown |
| Time to first frame, first open in the page | 195 ms | 185 ms |
| Time to first frame, later opens | 41 to 62 ms | 22 to 24 ms |
| Jump to another time | 32 to 370 ms | 15 to 39 ms |
| Graphics memory, highest increase of the whole card | about 1,330 MB | about 100 MB |
| Edge processes, private memory | about 1,190 MB, 290 before | about 440 MB, 260 before |
| Video decoder load, highest | 98 % | 9 % |

- A jump in the `.OSV` decodes from the previous sync frame (60 frames apart in this clip), so its time depends on the position.
- `src/renderer.js` keeps one GPU device for all clips in the page. With a new device per clip, Edge kept about 200 MB for each clip opened. Now it is about 12 MB each. Reloading the page is still wise after hundreds of clips.
- With another job on the card, 248 of 249 `.OSV` frames were shown.

## Files the page refuses

A recording cut off before its index: "The file ends before its index was written. The recording is incomplete." An empty file: "The file is empty or too short." 

## Build and test

```bash
cd web
npm install
npm run dev
```

The page is at `http://127.0.0.1:5380`. The WASM is committed. To rebuild it, set `EMSDK` to an emsdk folder (made with Emscripten 7.0.5) and run `npm run wasm`. It fetches OpenOSV at `73d1785` into `.openosv` and applies `patches/`, so a change in this repository's `src/` needs a new commit in `scripts/fetch.sh`.

| Tool in `tools/` | Use |
| --- | --- |
| `probe.mjs` | Open a file in Node, no browser |
| `compare.mjs` | Decode and render in Edge, save pixels |
| `compare-planes.mjs` | Same, from planes decoded by FFmpeg |
| `psnr.py`, `sheet.py` | Compare with native pixels, make difference pictures |
| `play.mjs`, `speed.mjs` | Seek, replaced seeks, play, every frame; speed at 1280x720 |
| `shot.mjs` | Page screenshot at a size |
| `sample/` | Make a clip of a drawn scene with a real clip's camera data. No people in it |

The Edge tools expect an Edge DevTools port at `localhost:9380`. Edge on Windows must run in the signed-in desktop session; headless is enough. In a session started over SSH it has no hardware decoder and no visible canvas. Use a new profile with `--disable-sync --disable-extensions --allow-browser-signin=false`, otherwise Edge signs in with the Windows account and syncs personal data into the test profile.

OpenOSV is Apache-2.0: `LICENSE`, `NOTICE` and the marks on changed files must stay.
