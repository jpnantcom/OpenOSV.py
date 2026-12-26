# SPDX-License-Identifier: Apache-2.0
"""Thin ctypes wrapper around osvpy.dll / libosvpy.so for in-process OpenOSV rendering & flat video decoding."""
from __future__ import annotations

import ctypes
import logging
import os
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable

try:
    from PIL import Image
except ImportError:  # pragma: no cover
    Image = None  # type: ignore[assignment]


class _OsvpyInfo(ctypes.Structure):
    _fields_ = [
        ("frame_count", ctypes.c_uint32),
        ("fps", ctypes.c_double),
        ("stream_width", ctypes.c_uint32),
        ("stream_height", ctypes.c_uint32),
        ("backend", ctypes.c_char * 32),
        ("device", ctypes.c_char * 128),
    ]


class _OsvpyVideoInfo(ctypes.Structure):
    _fields_ = [
        ("frame_count", ctypes.c_uint32),
        ("fps", ctypes.c_double),
        ("width", ctypes.c_uint32),
        ("height", ctypes.c_uint32),
        ("codec", ctypes.c_char * 32),
        ("hw_accel", ctypes.c_char * 32),
    ]


@dataclass(frozen=True)
class ClipInfo:
    frame_count: int
    fps: float
    stream_width: int
    stream_height: int
    backend: str
    device: str


@dataclass(frozen=True)
class VideoInfo:
    frame_count: int
    fps: float
    width: int
    height: int
    codec: str
    hw_accel: str


logger = logging.getLogger(__name__)

LIB_NAME = "osvpy.dll" if sys.platform == "win32" else "libosvpy.so"


def find_osvpy_dll() -> Path:
    env_dll = os.environ.get("OSVPY_DLL")
    if env_dll and Path(env_dll).is_file():
        return Path(env_dll).resolve()

    here = Path(__file__).resolve().parent
    if sys.platform == "win32":
        candidates = [
            here / "bin" / "osvpy.dll",
            here / "osvpy.dll",
            here.parent / "build" / "vs18-opencl" / "bin" / "osvpy.dll",
            here.parent / "build" / "osvpy" / "osvpy.dll",
            Path(r"D:\Dev\NC\OpenOSV\build\vs18-opencl\bin\osvpy.dll"),
            Path(r"D:\Programs\OpenOSV\osvpy.dll"),
        ]
        hint = "build D:\\Dev\\NC\\OpenOSV\\python\\build_osvpy.ps1"
    else:
        candidates = [
            here / "bin" / "linux" / LIB_NAME,
            here / LIB_NAME,
            here.parent / "build" / "osvpy-linux" / "bin" / LIB_NAME,
        ]
        hint = "build it with python/build_osvpy.sh from OpenOSV.py"
    for p in candidates:
        if p.is_file():
            logger.debug("Found native library: %s", p)
            return p.resolve()
    logger.debug("Native library not found in: %s", [str(p) for p in candidates])
    raise FileNotFoundError(f"{LIB_NAME} not found. Set OSVPY_DLL or {hint}")


_LIB: ctypes.CDLL | None = None
_DLL_DIRS: list[object] = []


def _load_lib(dll_path: Path | None = None) -> ctypes.CDLL:
    global _LIB
    if _LIB is not None and dll_path is None:
        return _LIB

    path = dll_path.resolve() if dll_path else find_osvpy_dll()
    if hasattr(os, "add_dll_directory"):
        _DLL_DIRS.append(os.add_dll_directory(str(path.parent)))
    logger.debug("Loading native library: %s", path)
    lib = ctypes.CDLL(str(path))

    lib.osvpy_open.argtypes = [
        ctypes.c_char_p,
        ctypes.c_char_p,
        ctypes.c_char_p,
        ctypes.c_char_p,
        ctypes.c_int,
        ctypes.POINTER(ctypes.c_void_p),
    ]
    lib.osvpy_open.restype = ctypes.c_int

    lib.osvpy_get_info.argtypes = [ctypes.c_void_p, ctypes.POINTER(_OsvpyInfo)]
    lib.osvpy_get_info.restype = ctypes.c_int

    lib.osvpy_render_rgba8.argtypes = [
        ctypes.c_void_p,
        ctypes.c_uint32,
        ctypes.c_int,
        ctypes.c_int,
        ctypes.c_double,
        ctypes.c_double,
        ctypes.c_double,
        ctypes.c_double,
        ctypes.c_void_p,
        ctypes.c_size_t,
    ]
    lib.osvpy_render_rgba8.restype = ctypes.c_int

    lib.osvpy_close.argtypes = [ctypes.c_void_p]
    lib.osvpy_close.restype = None

    if hasattr(lib, "osvpy_video_open"):
        lib.osvpy_video_open.argtypes = [
            ctypes.c_char_p,
            ctypes.c_uint32,
            ctypes.c_int,
            ctypes.POINTER(ctypes.c_void_p),
        ]
        lib.osvpy_video_open.restype = ctypes.c_int

        lib.osvpy_video_get_info.argtypes = [ctypes.c_void_p, ctypes.POINTER(_OsvpyVideoInfo)]
        lib.osvpy_video_get_info.restype = ctypes.c_int

        lib.osvpy_video_read_rgba8.argtypes = [
            ctypes.c_void_p,
            ctypes.c_uint32,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_void_p,
            ctypes.c_size_t,
        ]
        lib.osvpy_video_read_rgba8.restype = ctypes.c_int

        lib.osvpy_video_close.argtypes = [ctypes.c_void_p]
        lib.osvpy_video_close.restype = None

    lib.osvpy_last_error.argtypes = []
    lib.osvpy_last_error.restype = ctypes.c_char_p

    if dll_path is None:
        _LIB = lib
    return lib


class OsvClip:
    """Open an .OSV or .LRF clip once and render arbitrary reframed views in-process."""

    def __init__(
        self,
        path: str | Path,
        *,
        color: str = "709",
        stab: str = "off",
        device: str = "auto",
        threads: int = 0,
        dll_path: Path | None = None,
    ) -> None:
        self._lib = _load_lib(dll_path)
        self._handle = ctypes.c_void_p()
        rc = self._lib.osvpy_open(
            str(path).encode("utf-8"),
            color.encode("utf-8"),
            stab.encode("utf-8"),
            device.encode("utf-8"),
            int(threads),
            ctypes.byref(self._handle),
        )
        if rc != 0 or not self._handle.value:
            err = (self._lib.osvpy_last_error() or b"unknown error").decode("utf-8", "replace")
            raise RuntimeError(f"osvpy_open failed ({rc}): {err}")

        raw_info = _OsvpyInfo()
        self._lib.osvpy_get_info(self._handle, ctypes.byref(raw_info))
        self.info = ClipInfo(
            frame_count=int(raw_info.frame_count),
            fps=float(raw_info.fps),
            stream_width=int(raw_info.stream_width),
            stream_height=int(raw_info.stream_height),
            backend=raw_info.backend.decode("utf-8", "replace"),
            device=raw_info.device.decode("utf-8", "replace"),
        )
        self._buf: ctypes.Array[ctypes.c_ubyte] | None = None
        self._buf_size = 0

    def __enter__(self) -> "OsvClip":
        return self

    def __exit__(self, *_: object) -> None:
        self.close()

    def __del__(self) -> None:
        self.close()

    def close(self) -> None:
        if getattr(self, "_handle", None) and self._handle.value:
            self._lib.osvpy_close(self._handle)
            self._handle = ctypes.c_void_p()

    def render_rgba_bytes(
        self,
        frame_index: int,
        width: int = 640,
        height: int = 360,
        *,
        yaw: float = 0.0,
        pitch: float = 0.0,
        roll: float = 0.0,
        fov: float = 90.0,
    ) -> bytes:
        needed = int(width) * int(height) * 4
        if self._buf is None or self._buf_size < needed:
            self._buf = (ctypes.c_ubyte * needed)()
            self._buf_size = needed
        rc = self._lib.osvpy_render_rgba8(
            self._handle,
            int(max(0, frame_index)),
            int(width),
            int(height),
            float(yaw),
            float(pitch),
            float(roll),
            float(fov),
            ctypes.byref(self._buf),
            needed,
        )
        if rc != 0:
            err = (self._lib.osvpy_last_error() or b"unknown error").decode("utf-8", "replace")
            raise RuntimeError(f"osvpy_render_rgba8 failed ({rc}): {err}")
        return bytes(memoryview(self._buf)[:needed])

    def render_image(
        self,
        frame_index: int,
        width: int = 640,
        height: int = 360,
        *,
        yaw: float = 0.0,
        pitch: float = 0.0,
        roll: float = 0.0,
        fov: float = 90.0,
    ):
        if Image is None:
            raise RuntimeError("Pillow is required for render_image(); use render_rgba_bytes() instead")
        data = self.render_rgba_bytes(frame_index, width, height, yaw=yaw, pitch=pitch, roll=roll, fov=fov)
        return Image.frombytes("RGBA", (int(width), int(height)), data)

    def iter_tween(
        self,
        start_frame: int,
        end_frame: int,
        *,
        width: int = 640,
        height: int = 360,
        yaw_range: tuple[float, float] = (0.0, 0.0),
        pitch_range: tuple[float, float] = (0.0, 0.0),
        roll_range: tuple[float, float] = (0.0, 0.0),
        fov_range: tuple[float, float] = (90.0, 90.0),
    ) -> Iterable[tuple[int, bytes]]:
        """Yield (frame_index, rgba8_bytes) with linear per-frame yaw/pitch/roll/fov tweening."""
        total = max(1, end_frame - start_frame)
        for i in range(end_frame - start_frame + 1):
            t = i / total
            f = start_frame + i
            yield (
                f,
                self.render_rgba_bytes(
                    f,
                    width,
                    height,
                    yaw=yaw_range[0] + (yaw_range[1] - yaw_range[0]) * t,
                    pitch=pitch_range[0] + (pitch_range[1] - pitch_range[0]) * t,
                    roll=roll_range[0] + (roll_range[1] - roll_range[0]) * t,
                    fov=fov_range[0] + (fov_range[1] - fov_range[0]) * t,
                ),
            )


class OsvVideoClip:
    """Open a flat MP4/MOV/LRF video once for hardware-accelerated in-process frame decoding."""

    def __init__(
        self,
        path: str | Path,
        *,
        track_id: int = 1,
        threads: int = 0,
        dll_path: Path | None = None,
    ) -> None:
        self._lib = _load_lib(dll_path)
        if not hasattr(self._lib, "osvpy_video_open"):
            raise RuntimeError(f"Loaded {LIB_NAME} does not export osvpy_video_open; rebuild {LIB_NAME}")
        self._handle = ctypes.c_void_p()
        rc = self._lib.osvpy_video_open(
            str(path).encode("utf-8"),
            int(max(1, track_id)),
            int(threads),
            ctypes.byref(self._handle),
        )
        if rc != 0 or not self._handle.value:
            err = (self._lib.osvpy_last_error() or b"unknown error").decode("utf-8", "replace")
            raise RuntimeError(f"osvpy_video_open failed ({rc}): {err}")

        raw_info = _OsvpyVideoInfo()
        self._lib.osvpy_video_get_info(self._handle, ctypes.byref(raw_info))
        self.info = VideoInfo(
            frame_count=int(raw_info.frame_count),
            fps=float(raw_info.fps),
            width=int(raw_info.width),
            height=int(raw_info.height),
            codec=raw_info.codec.decode("utf-8", "replace"),
            hw_accel=raw_info.hw_accel.decode("utf-8", "replace"),
        )
        self._buf: ctypes.Array[ctypes.c_ubyte] | None = None
        self._buf_size = 0

    def __enter__(self) -> "OsvVideoClip":
        return self

    def __exit__(self, *_: object) -> None:
        self.close()

    def __del__(self) -> None:
        self.close()

    def close(self) -> None:
        if getattr(self, "_handle", None) and self._handle.value:
            self._lib.osvpy_video_close(self._handle)
            self._handle = ctypes.c_void_p()

    def read_rgba_bytes(self, frame_index: int, width: int = 480, height: int = 270) -> bytes:
        needed = int(width) * int(height) * 4
        if self._buf is None or self._buf_size < needed:
            self._buf = (ctypes.c_ubyte * needed)()
            self._buf_size = needed
        rc = self._lib.osvpy_video_read_rgba8(
            self._handle,
            int(max(0, frame_index)),
            int(width),
            int(height),
            ctypes.byref(self._buf),
            needed,
        )
        if rc != 0:
            err = (self._lib.osvpy_last_error() or b"unknown error").decode("utf-8", "replace")
            raise RuntimeError(f"osvpy_video_read_rgba8 failed ({rc}): {err}")
        return bytes(memoryview(self._buf)[:needed])

    def read_image(self, frame_index: int, width: int = 480, height: int = 270):
        if Image is None:
            raise RuntimeError("Pillow is required for read_image(); use read_rgba_bytes() instead")
        data = self.read_rgba_bytes(frame_index, width, height)
        return Image.frombytes("RGBA", (int(width), int(height)), data)
