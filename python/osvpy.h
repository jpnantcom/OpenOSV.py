// SPDX-License-Identifier: Apache-2.0
// Minimal cross-platform C-ABI wrapper around OpenOSV's C++20 rendering pipeline.
#pragma once

#include <stddef.h>
#include <stdint.h>

#if defined(_WIN32)
#  if defined(OSVPY_EXPORTS)
#    define OSVPY_API __declspec(dllexport)
#  else
#    define OSVPY_API __declspec(dllimport)
#  endif
#else
#  define OSVPY_API __attribute__((visibility("default")))
#endif

#ifdef __cplusplus
extern "C" {
#endif

typedef struct osvpy_handle osvpy_handle;
typedef struct osvpy_video_handle osvpy_video_handle;
typedef struct osvpy_eac_handle osvpy_eac_handle;

typedef struct osvpy_info {
    uint32_t frame_count;
    double fps;
    uint32_t stream_width;
    uint32_t stream_height;
    char backend[32];
    char device[128];
} osvpy_info;

typedef struct osvpy_video_info {
    uint32_t frame_count;
    double fps;
    uint32_t width;
    uint32_t height;
    char codec[32];
    char hw_accel[32];
} osvpy_video_info;

/**
 * Open an .OSV or .LRF clip once for in-process frame rendering.
 *
 * @param path    UTF-8 path to .OSV or .LRF file.
 * @param color   "709", "pq", "hlg", "linear", or "dlogm" (default "709" if null/empty).
 * @param stab    "off", "horizon", "full", "smooth", or "smooth-horizon" (default "off").
 * @param device  "auto", "opencl", or "cpu" (default "auto").
 * @param threads Worker thread count (0 = auto).
 * @param out     Receives allocated handle on success.
 * @return        0 on success, non-zero on error (check osvpy_last_error()).
 */
OSVPY_API int osvpy_open(
    const char* path,
    const char* color,
    const char* stab,
    const char* device,
    int threads,
    osvpy_handle** out);

/**
 * Query basic metadata and active backend for an open clip.
 */
OSVPY_API int osvpy_get_info(osvpy_handle* h, osvpy_info* out);

/**
 * Render a single reframed rectilinear view into a caller-allocated RGBA8 buffer.
 *
 * Caches the most recently decoded frame pair inside `h`, so changing yaw/pitch/roll/fov
 * on the same `frame_index` re-renders immediately on the GPU without re-decoding.
 *
 * @param out_rgba8  Caller buffer of at least out_w * out_h * 4 bytes.
 * @param out_bytes  Byte capacity of out_rgba8.
 * @return           0 on success, non-zero on error (check osvpy_last_error()).
 */
OSVPY_API int osvpy_render_rgba8(
    osvpy_handle* h,
    uint32_t frame_index,
    int out_w,
    int out_h,
    double yaw_deg,
    double pitch_deg,
    double roll_deg,
    double hfov_deg,
    uint8_t* out_rgba8,
    size_t out_bytes);

/**
 * Close the clip handle and release decoder/GPU resources.
 */
OSVPY_API void osvpy_close(osvpy_handle* h);

/**
 * Open a plain MP4/MOV/LRF (or single track of an .OSV) for fast in-process
 * hardware-accelerated decoding via OpenOSV's libavcodec decoder.
 *
 * @param path      UTF-8 path to video file.
 * @param track_id  1-based track id / video stream index (default 1 if 0).
 * @param threads   Worker thread count (0 = auto).
 * @param out       Receives allocated handle on success.
 * @return          0 on success, non-zero on error (check osvpy_last_error()).
 */
OSVPY_API int osvpy_video_open(
    const char* path,
    uint32_t track_id,
    int threads,
    osvpy_video_handle** out);

/**
 * Query basic metadata and active hardware decoder for an open flat video.
 */
OSVPY_API int osvpy_video_get_info(osvpy_video_handle* h, osvpy_video_info* out);

/**
 * Decode a single frame from a flat video and write BT.709 RGBA8 pixels scaled
 * to fit `out_w x out_h` (aspect-preserved with black letterbox bars).
 *
 * @param out_rgba8  Caller buffer of at least out_w * out_h * 4 bytes.
 * @param out_bytes  Byte capacity of out_rgba8.
 * @return           0 on success, non-zero on error (check osvpy_last_error()).
 */
OSVPY_API int osvpy_video_read_rgba8(
    osvpy_video_handle* h,
    uint32_t frame_index,
    int out_w,
    int out_h,
    uint8_t* out_rgba8,
    size_t out_bytes);

/**
 * Close a flat video handle and release decoder resources.
 */
OSVPY_API void osvpy_video_close(osvpy_video_handle* h);

/**
 * Open a clip holding one equi-angular cubemap split over two video tracks
 * (GoPro .360). View axes: +X right, +Y forward, +Z up.
 */
OSVPY_API int osvpy_eac_open(const char* path, int threads, osvpy_eac_handle** out);

OSVPY_API int osvpy_eac_get_info(osvpy_eac_handle* h, osvpy_video_info* out);

/**
 * Like osvpy_render_rgba8. `orientation` is a row-major 3x3 matrix taking
 * view-space rays into camera space, or null for identity.
 */
OSVPY_API int osvpy_eac_render_rgba8(
    osvpy_eac_handle* h,
    uint32_t frame_index,
    int out_w,
    int out_h,
    double yaw_deg,
    double pitch_deg,
    double roll_deg,
    double hfov_deg,
    const double* orientation,
    uint8_t* out_rgba8,
    size_t out_bytes);

OSVPY_API void osvpy_eac_close(osvpy_eac_handle* h);

/**
 * Return the last error message on the current thread (never null).
 */
OSVPY_API const char* osvpy_last_error(void);

#ifdef __cplusplus
}
#endif
