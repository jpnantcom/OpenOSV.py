# OpenOSV.py

Fork of [Kemerd/OpenOSV](https://github.com/Kemerd/OpenOSV) that adds an in-process C-ABI shared library (`osvpy.dll`), a thin Python `ctypes` wrapper, and a Windows OpenCL + CPU build script.

For full documentation on OpenOSV's stitcher, colour pipeline, Premiere Pro / DaVinci Resolve / VEGAS Pro plug-ins, `osvtool`, OpenOSV Studio, and prebuilt releases, see the [upstream OpenOSV repository](https://github.com/Kemerd/OpenOSV) (`https://github.com/Kemerd/OpenOSV`).

## What This Fork Adds

| Path | Purpose |
|---|---|
| `python/osvpy.h` | Minimal cross-platform C-ABI header exporting `osvpy_open`, `osvpy_get_info`, `osvpy_render_rgba8`, `osvpy_close`, and `osvpy_last_error`. |
| `python/osvpy.cpp` | Implementation wrapping OpenOSV's C++20 rendering pipeline with per-handle caching of the most recently decoded frame pair. |
| `python/osvpy.py` | Thin Python `ctypes` wrapper exposing `OsvClip`, `ClipInfo`, and `find_osvpy_dll()`. |
| `python/CMakeLists.txt` | CMake configuration to build `osvpy.dll` against the OpenCL build outputs. |
| `python/build_osvpy.ps1` | PowerShell script to build `osvpy.dll` and stage it into `build\vs18-opencl\bin\`. |
| `build_opencl.ps1` | PowerShell script to build OpenOSV in Release mode with OpenCL + CPU (CUDA, tests, OFX, Premiere, and GUI disabled). |
| `web/` | OpenOSV in the browser: the parser, geometry and colour set-up as WebAssembly, the pixel kernel as a WebGPU compute shader. Plays `.OSV` and `.LRF` files on the user's device. See [web/README.md](web/README.md). |

## Building

Both scripts target Windows with Visual Studio 2026 (`vcvars64.bat`) and tools staged under `D:\Programs` (adjust the paths at the top of each script if your environment differs).

1. Build OpenOSV (OpenCL + CPU, Release):

   ```powershell
   .\build_opencl.ps1
   ```

2. Build and stage `osvpy.dll` alongside the runtime DLLs in `build\vs18-opencl\bin\`:

   ```powershell
   .\python\build_osvpy.ps1
   ```

## Python Usage

`find_osvpy_dll()` checks the `OSVPY_DLL` environment variable first, then common local build/install locations (`build/vs18-opencl/bin/osvpy.dll`, `build/osvpy/osvpy.dll`).

```python
from python.osvpy import OsvClip

with OsvClip(
    "CAM_0001.OSV",
    color="709",          # "709", "pq", "hlg", "linear", or "dlogm"
    stab="off",           # "off", "horizon", "full", "smooth", or "smooth-horizon"
    device="auto",        # "auto", "opencl", or "cpu"
    threads=0,            # 0 = auto
) as clip:
    print(clip.info)      # ClipInfo(frame_count, fps, stream_width, stream_height, backend, device)

    # Render a single reframed rectilinear view (raw RGBA8 bytes)
    rgba = clip.render_rgba_bytes(0, width=640, height=360, yaw=0.0, pitch=0.0, roll=0.0, fov=90.0)

    # Requires Pillow:
    img = clip.render_image(0, width=640, height=360, yaw=45.0, pitch=-10.0, fov=100.0)
    img.save("frame0.png")

    # Linear camera tween across a frame range:
    for frame_idx, frame_rgba in clip.iter_tween(
        0, 60,
        width=640, height=360,
        yaw_range=(0.0, 90.0),
        pitch_range=(0.0, 0.0),
        roll_range=(0.0, 0.0),
        fov_range=(90.0, 100.0),
    ):
        pass
```

Changing `yaw`, `pitch`, `roll`, or `fov` on the same `frame_index` re-renders from the cached decoded frame pair without re-decoding.

## C-ABI Surface (`python/osvpy.h`)

- `osvpy_open(path, color, stab, device, threads, &handle)` — open an `.OSV` or `.LRF` clip once for in-process rendering.
- `osvpy_get_info(handle, &info)` — read `frame_count`, `fps`, `stream_width`, `stream_height`, `backend`, and `device`.
- `osvpy_render_rgba8(handle, frame_index, out_w, out_h, yaw_deg, pitch_deg, roll_deg, hfov_deg, out_rgba8, out_bytes)` — render a reframed view into a caller-allocated RGBA8 buffer.
- `osvpy_close(handle)` — release decoder and GPU resources.
- `osvpy_last_error()` — return the last error message on the current thread.

## Licence

Apache-2.0 — same as [upstream OpenOSV](https://github.com/Kemerd/OpenOSV/blob/main/LICENSE). See [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE).
