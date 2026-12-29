// SPDX-License-Identifier: Apache-2.0
// Minimal cross-platform C-ABI wrapper around OpenOSV's C++20 rendering pipeline.

#include "osvpy.h"

#include "osv/color/AutoDetect.h"
#include "osv/color/ColorParams.h"
#include "osv/container/OsvFile.h"
#include "osv/core/ThreadPool.h"
#include "osv/geom/AttitudeTrack.h"
#include "osv/geom/Blend.h"
#include "osv/geom/ConventionProbe.h"
#include "osv/geom/LensProtector.h"
#include "osv/geom/LensRig.h"
#include "osv/geom/Stabilization.h"
#include "osv/geom/StreamScaling.h"
#include "osv/geom/VirtualCamera.h"
#include "osv/meta/CalibrationSelector.h"
#include "osv/meta/FormatDetector.h"
#include "osv/meta/MetadataTrack.h"
#include "osv/render/ImageRGBAf.h"
#include "osv/render/RenderParamsBuilder.h"
#include "osv/render/Renderer.h"
#if defined(OSV_HAVE_OPENCL)
#  include "osv/render/OpenClRenderer.h"
#endif
#include "osv/video/Decoder.h"
#include "osv/video/DualStreamReader.h"

#include <algorithm>
#include <array>
#include <cctype>
#include <cmath>
#include <cstring>
#include <filesystem>
#include <future>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

namespace {

thread_local std::string g_last_error;

void set_error(std::string msg) {
    g_last_error = std::move(msg);
}

std::string to_lower(std::string s) {
    std::transform(s.begin(), s.end(), s.begin(), [](unsigned char c) {
        return static_cast<char>(std::tolower(c));
    });
    return s;
}

void copy_str(char* dst, size_t dst_size, const std::string& src) {
    if (!dst || dst_size == 0) return;
    const size_t n = std::min(dst_size - 1, src.size());
    if (n > 0) std::memcpy(dst, src.data(), n);
    dst[n] = '\0';
}

inline uint8_t f32_to_u8(float v) noexcept {
    if (!(v > 0.0f)) return 0u;
    if (v >= 1.0f) return 255u;
    return static_cast<uint8_t>(v * 255.0f + 0.5f);
}


// Fast BT.709 YCbCr 4:2:0 (10-bit PlanarFrame16 scale) -> letterboxed RGBA8.
void convert_planar16_to_rgba8_fit(
    const osv::video::PlanarFrame16& f,
    int out_w,
    int out_h,
    uint8_t* out_rgba8) {
    const int src_w = static_cast<int>(f.width);
    const int src_h = static_cast<int>(f.height);
    const size_t out_bytes = static_cast<size_t>(out_w) * static_cast<size_t>(out_h) * 4u;
    std::memset(out_rgba8, 0, out_bytes);
    for (int y = 0; y < out_h; ++y) {
        uint8_t* row = out_rgba8 + static_cast<size_t>(y) * static_cast<size_t>(out_w) * 4u;
        for (int x = 0; x < out_w; ++x) {
            row[x * 4 + 3] = 255u;
        }
    }
    if (src_w <= 0 || src_h <= 0 || !f.valid()) return;

    const double sx = static_cast<double>(out_w) / static_cast<double>(src_w);
    const double sy = static_cast<double>(out_h) / static_cast<double>(src_h);
    const double scale = std::min(sx, sy);
    const int draw_w = std::max(1, std::min(out_w, static_cast<int>(std::lround(src_w * scale))));
    const int draw_h = std::max(1, std::min(out_h, static_cast<int>(std::lround(src_h * scale))));
    const int off_x = (out_w - draw_w) / 2;
    const int off_y = (out_h - draw_h) / 2;

    const bool narrow = f.narrowRange;
    const float inv_y = narrow ? (1.0f / 876.0f) : (1.0f / 1023.0f);
    const float inv_c = narrow ? (1.0f / 896.0f) : (1.0f / 1023.0f);
    const float y_off = narrow ? 64.0f : 0.0f;

    const uint32_t max_cx = f.chromaW > 0 ? f.chromaW - 1u : 0u;
    const uint32_t max_cy = f.chromaH > 0 ? f.chromaH - 1u : 0u;

    for (int dy = 0; dy < draw_h; ++dy) {
        const uint32_t py = std::min(
            static_cast<uint32_t>(src_h - 1),
            static_cast<uint32_t>((static_cast<double>(dy) + 0.5) * src_h / draw_h));
        const uint32_t cy = std::min(max_cy, py >> 1);
        uint8_t* dst_row = out_rgba8 + (static_cast<size_t>(off_y + dy) * static_cast<size_t>(out_w) + static_cast<size_t>(off_x)) * 4u;

        for (int dx = 0; dx < draw_w; ++dx) {
            const uint32_t px = std::min(
                static_cast<uint32_t>(src_w - 1),
                static_cast<uint32_t>((static_cast<double>(dx) + 0.5) * src_w / draw_w));
            const uint32_t cx = std::min(max_cx, px >> 1);

            const float Y = (static_cast<float>(f.luma(px, py)) - y_off) * inv_y;
            const float Cb = (static_cast<float>(f.chroma(1, cx, cy)) - 512.0f) * inv_c;
            const float Cr = (static_cast<float>(f.chroma(2, cx, cy)) - 512.0f) * inv_c;

            // BT.709 limited/full range matrix
            const float r = Y + 1.5748f * Cr;
            const float g = Y - 0.187324f * Cb - 0.468124f * Cr;
            const float b = Y + 1.8556f * Cb;

            dst_row[dx * 4 + 0] = f32_to_u8(r);
            dst_row[dx * 4 + 1] = f32_to_u8(g);
            dst_row[dx * 4 + 2] = f32_to_u8(b);
            dst_row[dx * 4 + 3] = 255u;
        }
    }
}

struct EacSample {
    float y, cb, cr;
};

EacSample sample_plane(const osv::video::PlanarFrame16& f, float x, float y) {
    x = std::clamp(x - 0.5f, 0.0f, static_cast<float>(f.width - 1));
    y = std::clamp(y - 0.5f, 0.0f, static_cast<float>(f.height - 1));
    const uint32_t x0 = static_cast<uint32_t>(x), y0 = static_cast<uint32_t>(y);
    const float fx = x - static_cast<float>(x0), fy = y - static_cast<float>(y0);
    const float top = f.luma(x0, y0) * (1.0f - fx) + f.luma(x0 + 1, y0) * fx;
    const float bottom = f.luma(x0, y0 + 1) * (1.0f - fx) + f.luma(x0 + 1, y0 + 1) * fx;
    return {top * (1.0f - fy) + bottom * fy,
            static_cast<float>(f.chroma(1, x0 >> 1, y0 >> 1)),
            static_cast<float>(f.chroma(2, x0 >> 1, y0 >> 1))};
}

EacSample sample_face(const osv::video::PlanarFrame16& f, int slot, float lx, float ly) {
    const float size = static_cast<float>(f.height);
    const float overlap = (static_cast<float>(f.width) - 3.0f * size) * 0.5f;
    if (slot == 1) {
        return sample_plane(f, size + overlap + lx, ly);
    }
    const float base = slot == 0 ? 0.0f : 2.0f * size + overlap;
    const float seam = (size + overlap) * 0.5f;
    if (lx <= seam - overlap) {
        return sample_plane(f, base + lx, ly);
    }
    if (lx >= seam) {
        return sample_plane(f, base + lx + overlap, ly);
    }
    const float w = (lx - (seam - overlap)) / overlap;
    const EacSample a = sample_plane(f, base + lx, ly);
    const EacSample b = sample_plane(f, base + lx + overlap, ly);
    return {a.y + (b.y - a.y) * w, a.cb + (b.cb - a.cb) * w, a.cr + (b.cr - a.cr) * w};
}

EacSample sample_eac(const osv::video::PlanarFrame16& front, const osv::video::PlanarFrame16& rear,
                     const osv::Vec3d& d) {
    const double ax = std::abs(d.x), ay = std::abs(d.y), az = std::abs(d.z);
    double a = 0.0, b = 0.0;
    int slot = 1;
    bool turned = false;
    if (ay >= ax && ay >= az) {
        turned = d.y < 0.0;
        a = d.x / d.y;
        b = d.z / ay;
    } else if (ax >= az) {
        slot = d.x < 0.0 ? 0 : 2;
        a = (d.x < 0.0 ? d.y : -d.y) / ax;
        b = d.z / ax;
    } else {
        turned = true;
        slot = d.z > 0.0 ? 2 : 0;
        a = -d.x / az;
        b = (d.z > 0.0 ? d.y : -d.y) / az;
    }
    const auto& frame = turned ? rear : front;
    const float size = static_cast<float>(frame.height);
    const float fx = static_cast<float>((std::atan(a) * (4.0 / osv::kPi) + 1.0) * 0.5) * size;
    const float fy = static_cast<float>((1.0 - std::atan(b) * (4.0 / osv::kPi)) * 0.5) * size;
    return turned ? sample_face(frame, slot, size - fy, fx) : sample_face(frame, slot, fx, fy);
}

}  // namespace

struct osvpy_handle {
    std::mutex mu;
    std::unique_ptr<osv::OsvFile> file;
    osv::meta::MetadataTrack track;
    osv::meta::FormatInfo format;
    osv::meta::CalibrationSet calibration;
    osv::geom::LensRig rig;
    osv::geom::BlendParams blendParams;
    osv::color::InputEncoding inputEncoding = osv::color::InputEncoding::DLogM;
    osv::color::OutputTransfer outputTransfer = osv::color::OutputTransfer::Rec709;
    OsvColorParams color{};
    std::optional<osv::geom::AttitudeTrack> attitude;
    osv::geom::StabilizationParams stabParams;
    std::vector<osv::Quatd> smoothedAttitude;
    osv::Quatd referenceAttitude;
    std::unique_ptr<osv::ThreadPool> pool;
    std::unique_ptr<osv::video::DualStreamReader> reader;
    std::unique_ptr<osv::render::IRenderer> renderer;
    std::string backendName;
    std::string deviceName;

    // Single-frame cache for instant yaw/pitch/fov scrubbing on the same frame
    bool hasCachedFrame = false;
    uint32_t cachedFrameIndex = 0;
    osv::video::FramePair cachedPair;
    osv::render::ImageRGBAf scratchImage;

    osv::Mat3d stabilizationFor(uint32_t frameIndex) const {
        if (!attitude || stabParams.mode == osv::geom::StabilizationMode::Off) {
            return stabParams.mount;
        }
        double tUs = attitude->beginUs();
        auto fm = track.frame(frameIndex);
        if (fm.ok()) {
            tUs = static_cast<double>(fm.value().timestampUs);
        } else if (reader && reader->fps() > 0.0) {
            tUs += static_cast<double>(frameIndex) * 1e6 / reader->fps();
        }
        const osv::Quatd wfb = attitude->worldFromBody(tUs);
        std::optional<osv::Quatd> smoothed;
        if (osv::geom::stabilizationUsesSmoothing(stabParams.mode) && frameIndex < smoothedAttitude.size()) {
            smoothed = smoothedAttitude[frameIndex];
        }
        return osv::geom::stabilizationBodyFromWorld(wfb, stabParams, referenceAttitude, attitude->worldUp(), smoothed);
    }
};

struct osvpy_video_handle {
    std::mutex mu;
    osv::video::HevcStreamDecoder decoder;
    bool hasCachedFrame = false;
    uint32_t cachedFrameIndex = 0;
    osv::video::PlanarFrame16 cachedFrame;
};

struct osvpy_eac_handle {
    std::mutex mu;
    std::array<osv::video::HevcStreamDecoder, 2> decoder;
    std::array<osv::video::PlanarFrame16, 2> frame;
    std::unique_ptr<osv::ThreadPool> pool;
    bool hasCachedFrame = false;
    uint32_t cachedFrameIndex = 0;
};

extern "C" {

OSVPY_API const char* osvpy_last_error(void) {
    return g_last_error.c_str();
}

OSVPY_API int osvpy_open(
    const char* path,
    const char* color_str,
    const char* stab_str,
    const char* device_str,
    int threads,
    osvpy_handle** out) {
    if (!path || !*path || !out) {
        set_error("osvpy_open: invalid path or null out pointer");
        return -1;
    }
    *out = nullptr;

    try {
        auto h = std::make_unique<osvpy_handle>();
        const std::filesystem::path input = std::filesystem::u8path(path);

        auto fileRes = osv::OsvFile::open(input);
        if (!fileRes.ok()) {
            set_error("OsvFile::open failed: " + fileRes.error().message);
            return -2;
        }
        h->file = std::make_unique<osv::OsvFile>(std::move(fileRes.value()));

        auto trackRes = osv::meta::MetadataTrack::load(*h->file);
        if (!trackRes.ok()) {
            set_error("MetadataTrack::load failed: " + trackRes.error().message);
            return -3;
        }
        h->track = std::move(trackRes.value());

        auto fmtRes = osv::meta::FormatDetector::detect(*h->file, &h->track);
        if (!fmtRes.ok()) {
            set_error("FormatDetector::detect failed: " + fmtRes.error().message);
            return -4;
        }
        h->format = std::move(fmtRes.value());

        if (!h->track.hasCalibration()) {
            set_error("clip carries no lens calibration");
            return -5;
        }

        osv::meta::CalibrationSelector::Options selOpt;
        std::vector<std::string> selWarnings;
        auto selRes = osv::meta::CalibrationSelector::choose(
            h->track.stream(), osv::meta::CalibrationChoice::Auto, selOpt, &selWarnings);
        if (!selRes.ok()) {
            set_error("CalibrationSelector::choose failed: " + selRes.error().message);
            return -6;
        }
        const auto selection = std::move(selRes.value());
        h->calibration = selection.set;

        const double calFxMean = 0.5 * (h->calibration.slave.fx + h->calibration.master.fx);
        auto scaleRes = osv::geom::StreamScaling::derive(
            static_cast<int>(h->format.lensW()), static_cast<int>(h->format.lensH()),
            static_cast<int>(h->format.sensorW), static_cast<int>(h->format.sensorH),
            h->format.digitalFocalLength, calFxMean, std::nullopt, nullptr);
        if (!scaleRes.ok()) {
            set_error("StreamScaling::derive failed: " + scaleRes.error().message);
            return -7;
        }

        osv::geom::ExtrinsicConvention conv;
        double lensFovDeg = 195.18;
        auto rigRes = osv::geom::LensRig::build(
            h->calibration, scaleRes.value(), osv::geom::FocalSource::DigitalFocalLength,
            h->format.digitalFocalLength, conv, lensFovDeg);
        if (!rigRes.ok()) {
            set_error("LensRig::build failed: " + rigRes.error().message);
            return -8;
        }
        h->rig = std::move(rigRes.value());

        if (selection.protectorCorrection) {
            auto foldRes = osv::geom::applyLensProtector(h->rig, osv::geom::ProtectorDirection::Forward, lensFovDeg);
            if (foldRes.ok()) {
                lensFovDeg = foldRes.value().lensFovDeg;
            }
        }
        h->blendParams.lensFovDeg = lensFovDeg;
        h->blendParams.featherDeg = 4.0;
        h->blendParams.useOcclusionMask = true;

        osv::video::DecoderOptions decOpt;
        decOpt.hw = osv::video::HwAccel::Auto;
        decOpt.threads = threads;
        auto readerRes = osv::video::DualStreamReader::open(input, h->format, decOpt);
        if (!readerRes.ok()) {
            set_error("DualStreamReader::open failed: " + readerRes.error().message);
            return -9;
        }
        h->reader = std::make_unique<osv::video::DualStreamReader>(std::move(readerRes.value()));

        // Color setup
        switch (h->format.colorMode) {
        case osv::meta::ColorMode::HLG:
        case osv::meta::ColorMode::Normal:
        case osv::meta::ColorMode::DLogM:
            h->inputEncoding = osv::color::inputEncodingForColorMode(h->format.colorMode);
            break;
        default: {
            auto pair = h->reader->read(0);
            if (pair.ok()) {
                const auto det = osv::color::detectColorMode(pair.value().lens[0]);
                h->inputEncoding = osv::color::inputEncodingForColorMode(det.guess);
                h->cachedPair = std::move(pair.value());
                h->cachedFrameIndex = 0;
                h->hasCachedFrame = true;
            }
            break;
        }
        }

        const std::string colorKey = to_lower(color_str && *color_str ? color_str : "709");
        if (!osv::color::parseOutputTransfer(colorKey, h->outputTransfer)) {
            set_error("unknown color transfer: " + colorKey);
            return -10;
        }
        h->color = osv::color::makeColorParams(
            osv::color::DlogMFit::DjiRefit, h->outputTransfer, 0.0f,
            h->inputEncoding, true, osv::video::kDecodedSampleBits, nullptr,
            osv::color::kBt2408SceneScale, osv::color::kDefaultLook,
            osv::color::kDefaultHdrPeakNits, osv::color::kDefaultHdrTone);

        // Stabilization setup
        const std::string stabKey = to_lower(stab_str && *stab_str ? stab_str : "off");
        if (stabKey == "horizon") {
            h->stabParams.mode = osv::geom::StabilizationMode::HorizonLock;
        } else if (stabKey == "full") {
            h->stabParams.mode = osv::geom::StabilizationMode::Full;
        } else if (stabKey == "smooth") {
            h->stabParams.mode = osv::geom::StabilizationMode::Smooth;
        } else if (stabKey == "smooth-horizon") {
            h->stabParams.mode = osv::geom::StabilizationMode::SmoothLevel;
        } else if (stabKey != "off") {
            set_error("unknown stab mode: " + stabKey);
            return -11;
        }
        h->stabParams.mount = osv::geom::productMount(h->track.schema());
        if (h->stabParams.mode != osv::geom::StabilizationMode::Off &&
            osv::geom::attitudeReadingVerified(h->track.schema())) {
            osv::geom::AttitudeTrack::Options attOpt;
            const auto detected = osv::geom::ConventionProbe::autoDetect(h->track);
            detected.applyTo(attOpt);
            attOpt.vibrationCutoffHz =
                osv::geom::captureMatchedCutoffHz(h->track.clip(), osv::geom::kStabilisationVibrationCutoffHz);
            auto attRes = osv::geom::AttitudeTrack::build(h->track, attOpt);
            if (attRes.ok() && attRes.value().sampleCount() > 0) {
                h->attitude = std::move(attRes.value());
                h->referenceAttitude = h->attitude->worldFromBody(h->attitude->beginUs());
                auto perFrame = h->attitude->perFrame(h->track);
                h->stabParams.mount = osv::geom::levellingMount(perFrame, h->attitude->worldUp());
                if (osv::geom::stabilizationUsesSmoothing(h->stabParams.mode)) {
                    h->smoothedAttitude = osv::geom::Smoother(h->stabParams.smoothSigmaFrames).smooth(perFrame);
                }
            }
        }

        // Renderer setup
        h->pool = std::make_unique<osv::ThreadPool>(threads > 0 ? static_cast<unsigned>(threads) : 0u);
        const std::string devKey = to_lower(device_str && *device_str ? device_str : "auto");
        auto rendRes = osv::render::makeRenderer(devKey, *h->pool, &h->backendName);
        if (!rendRes.ok()) {
            set_error("makeRenderer failed: " + rendRes.error().message);
            return -12;
        }
        h->renderer = std::move(rendRes.value());
        h->deviceName = h->backendName;
#if defined(OSV_HAVE_OPENCL)
        if (h->backendName == "opencl") {
            auto* ocl = dynamic_cast<osv::render::OpenClRenderer*>(h->renderer.get());
            if (ocl) {
                h->deviceName = ocl->activeDeviceName();
            }
        }
#endif

        *out = h.release();
        return 0;
    } catch (const std::exception& ex) {
        set_error(std::string("osvpy_open exception: ") + ex.what());
        return -99;
    }
}

OSVPY_API int osvpy_get_info(osvpy_handle* h, osvpy_info* out) {
    if (!h || !out) {
        set_error("osvpy_get_info: null argument");
        return -1;
    }
    std::lock_guard<std::mutex> lock(h->mu);
    std::memset(out, 0, sizeof(*out));
    out->frame_count = h->reader ? h->reader->frameCount() : 0u;
    out->fps = h->reader ? h->reader->fps() : h->format.fps;
    out->stream_width = h->format.streamW;
    out->stream_height = h->format.streamH;
    copy_str(out->backend, sizeof(out->backend), h->backendName);
    copy_str(out->device, sizeof(out->device), h->deviceName);
    return 0;
}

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
    size_t out_bytes) {
    if (!h || !out_rgba8 || out_w <= 0 || out_h <= 0) {
        set_error("osvpy_render_rgba8: invalid arguments");
        return -1;
    }
    const size_t needed = static_cast<size_t>(out_w) * static_cast<size_t>(out_h) * 4u;
    if (out_bytes < needed) {
        set_error("osvpy_render_rgba8: output buffer too small");
        return -2;
    }

    try {
        std::lock_guard<std::mutex> lock(h->mu);
        if (!h->reader || !h->renderer) {
            set_error("osvpy_render_rgba8: handle not initialized");
            return -3;
        }

        const uint32_t maxFrame = h->reader->frameCount() > 0 ? h->reader->frameCount() - 1u : 0u;
        const uint32_t clampedFrame = std::min(frame_index, maxFrame);

        if (!h->hasCachedFrame || h->cachedFrameIndex != clampedFrame) {
            auto pairRes = h->reader->read(clampedFrame);
            if (!pairRes.ok()) {
                set_error("DualStreamReader::read failed: " + pairRes.error().message);
                return -4;
            }
            h->cachedPair = std::move(pairRes.value());
            h->cachedFrameIndex = clampedFrame;
            h->hasCachedFrame = true;
        }

        osv::geom::VirtualCamera cam;
        cam.projection = osv::geom::Projection::Rectilinear;
        cam.w = out_w;
        cam.h = out_h;
        cam.yawDeg = yaw_deg;
        cam.pitchDeg = pitch_deg;
        cam.rollDeg = roll_deg;
        cam.hfovDeg = hfov_deg;

        auto jobRes = osv::render::RenderParamsBuilder()
                          .rig(h->rig)
                          .camera(cam)
                          .stabilization(h->stabilizationFor(clampedFrame))
                          .blend(h->blendParams, true)
                          .color(h->color)
                          .build(h->cachedPair);
        if (!jobRes.ok()) {
            set_error("RenderParamsBuilder::build failed: " + jobRes.error().message);
            return -5;
        }

        auto st = h->renderer->renderInto(jobRes.value(), h->scratchImage);
        if (!st.ok()) {
            set_error("renderer::renderInto failed: " + st.error().message);
            return -6;
        }

        const float* src = h->scratchImage.data.data();
        const size_t pixels = static_cast<size_t>(out_w) * static_cast<size_t>(out_h);
        for (size_t i = 0; i < pixels; ++i) {
            out_rgba8[i * 4u + 0u] = f32_to_u8(src[i * 4u + 0u]);
            out_rgba8[i * 4u + 1u] = f32_to_u8(src[i * 4u + 1u]);
            out_rgba8[i * 4u + 2u] = f32_to_u8(src[i * 4u + 2u]);
            out_rgba8[i * 4u + 3u] = 255u;
        }
        return 0;
    } catch (const std::exception& ex) {
        set_error(std::string("osvpy_render_rgba8 exception: ") + ex.what());
        return -99;
    }
}

OSVPY_API void osvpy_close(osvpy_handle* h) {
    delete h;
}

OSVPY_API int osvpy_video_open(
    const char* path,
    uint32_t track_id,
    int threads,
    osvpy_video_handle** out) {
    if (!path || !*path || !out) {
        set_error("osvpy_video_open: invalid path or null out pointer");
        return -1;
    }
    *out = nullptr;

    try {
        const std::filesystem::path input = std::filesystem::u8path(path);
        osv::video::DecoderOptions decOpt;
        decOpt.hw = osv::video::HwAccel::Auto;
        decOpt.threads = threads;
        decOpt.shareHwDevice = true;
        decOpt.deferFirstFrame = true;

        const uint32_t tid = track_id > 0 ? track_id : 1u;
        auto decRes = osv::video::HevcStreamDecoder::open(input, tid, decOpt);
        if (!decRes.ok()) {
            set_error("HevcStreamDecoder::open failed: " + decRes.error().message);
            return -2;
        }

        auto h = std::make_unique<osvpy_video_handle>();
        h->decoder = std::move(decRes.value());
        *out = h.release();
        return 0;
    } catch (const std::exception& ex) {
        set_error(std::string("osvpy_video_open exception: ") + ex.what());
        return -99;
    }
}

OSVPY_API int osvpy_video_get_info(osvpy_video_handle* h, osvpy_video_info* out) {
    if (!h || !out) {
        set_error("osvpy_video_get_info: null argument");
        return -1;
    }
    std::lock_guard<std::mutex> lock(h->mu);
    std::memset(out, 0, sizeof(*out));
    out->frame_count = h->decoder.frameCount();
    out->fps = h->decoder.fps();
    out->width = h->decoder.width();
    out->height = h->decoder.height();
    copy_str(out->codec, sizeof(out->codec), h->decoder.codecName());
    copy_str(out->hw_accel, sizeof(out->hw_accel), osv::video::hwAccelName(h->decoder.activeHw()));
    return 0;
}

OSVPY_API int osvpy_video_read_rgba8(
    osvpy_video_handle* h,
    uint32_t frame_index,
    int out_w,
    int out_h,
    uint8_t* out_rgba8,
    size_t out_bytes) {
    if (!h || !out_rgba8 || out_w <= 0 || out_h <= 0) {
        set_error("osvpy_video_read_rgba8: invalid arguments");
        return -1;
    }
    const size_t needed = static_cast<size_t>(out_w) * static_cast<size_t>(out_h) * 4u;
    if (out_bytes < needed) {
        set_error("osvpy_video_read_rgba8: output buffer too small");
        return -2;
    }

    try {
        std::lock_guard<std::mutex> lock(h->mu);
        if (!h->decoder.isOpen()) {
            set_error("osvpy_video_read_rgba8: handle not open");
            return -3;
        }
        const uint32_t maxFrame = h->decoder.frameCount() > 0 ? h->decoder.frameCount() - 1u : 0u;
        const uint32_t clampedFrame = std::min(frame_index, maxFrame);

        if (!h->hasCachedFrame || h->cachedFrameIndex != clampedFrame) {
            auto frameRes = h->decoder.decodeFrame(clampedFrame);
            if (!frameRes.ok()) {
                set_error("HevcStreamDecoder::decodeFrame failed: " + frameRes.error().message);
                return -4;
            }
            h->cachedFrame = std::move(frameRes.value());
            h->cachedFrameIndex = clampedFrame;
            h->hasCachedFrame = true;
        }

        convert_planar16_to_rgba8_fit(h->cachedFrame, out_w, out_h, out_rgba8);
        return 0;
    } catch (const std::exception& ex) {
        set_error(std::string("osvpy_video_read_rgba8 exception: ") + ex.what());
        return -99;
    }
}

OSVPY_API void osvpy_video_close(osvpy_video_handle* h) {
    delete h;
}

OSVPY_API int osvpy_eac_open(const char* path, int threads, osvpy_eac_handle** out) {
    if (!path || !*path || !out) {
        set_error("osvpy_eac_open: invalid path or null out pointer");
        return -1;
    }
    *out = nullptr;
    try {
        const std::filesystem::path input = std::filesystem::u8path(path);
        auto fileRes = osv::OsvFile::open(input);
        if (!fileRes.ok()) {
            set_error("OsvFile::open failed: " + fileRes.error().message);
            return -2;
        }
        const auto tracks = fileRes.value().tracksOfKind(osv::TrackKind::Video);
        if (tracks.size() < 2) {
            set_error("osvpy_eac_open: expected two video tracks");
            return -3;
        }
        osv::video::DecoderOptions decOpt;
        decOpt.hw = osv::video::HwAccel::Auto;
        decOpt.threads = threads;
        decOpt.shareHwDevice = true;
        decOpt.deferFirstFrame = true;
        auto h = std::make_unique<osvpy_eac_handle>();
        for (int i = 0; i < 2; ++i) {
            auto decRes = osv::video::HevcStreamDecoder::open(input, tracks[i]->trackId, decOpt);
            if (!decRes.ok()) {
                set_error("HevcStreamDecoder::open failed: " + decRes.error().message);
                return -4;
            }
            h->decoder[i] = std::move(decRes.value());
        }
        h->pool = std::make_unique<osv::ThreadPool>(threads > 0 ? static_cast<unsigned>(threads) : 0u);
        *out = h.release();
        return 0;
    } catch (const std::exception& ex) {
        set_error(std::string("osvpy_eac_open exception: ") + ex.what());
        return -99;
    }
}

OSVPY_API int osvpy_eac_get_info(osvpy_eac_handle* h, osvpy_video_info* out) {
    if (!h || !out) {
        set_error("osvpy_eac_get_info: null argument");
        return -1;
    }
    std::lock_guard<std::mutex> lock(h->mu);
    std::memset(out, 0, sizeof(*out));
    const auto& d = h->decoder[0];
    out->frame_count = std::min(d.frameCount(), h->decoder[1].frameCount());
    out->fps = d.fps();
    out->width = d.width();
    out->height = d.height();
    copy_str(out->codec, sizeof(out->codec), d.codecName());
    copy_str(out->hw_accel, sizeof(out->hw_accel), osv::video::hwAccelName(d.activeHw()));
    return 0;
}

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
    size_t out_bytes) {
    if (!h || !out_rgba8 || out_w <= 0 || out_h <= 0) {
        set_error("osvpy_eac_render_rgba8: invalid arguments");
        return -1;
    }
    if (out_bytes < static_cast<size_t>(out_w) * static_cast<size_t>(out_h) * 4u) {
        set_error("osvpy_eac_render_rgba8: output buffer too small");
        return -2;
    }
    try {
        std::lock_guard<std::mutex> lock(h->mu);
        const uint32_t count = std::min(h->decoder[0].frameCount(), h->decoder[1].frameCount());
        const uint32_t index = std::min(frame_index, count > 0 ? count - 1u : 0u);
        if (!h->hasCachedFrame || h->cachedFrameIndex != index) {
            auto second = std::async(std::launch::async, [h, index] { return h->decoder[1].decodeFrame(index); });
            auto first = h->decoder[0].decodeFrame(index);
            auto other = second.get();
            if (!first.ok() || !other.ok()) {
                set_error("HevcStreamDecoder::decodeFrame failed: " +
                          (first.ok() ? other.error().message : first.error().message));
                return -3;
            }
            h->frame[0] = std::move(first.value());
            h->frame[1] = std::move(other.value());
            h->cachedFrameIndex = index;
            h->hasCachedFrame = true;
        }

        osv::geom::VirtualCamera cam;
        cam.projection = osv::geom::Projection::Rectilinear;
        cam.w = out_w;
        cam.h = out_h;
        cam.yawDeg = yaw_deg;
        cam.pitchDeg = pitch_deg;
        cam.rollDeg = roll_deg;
        cam.hfovDeg = hfov_deg;
        if (!cam.isValid()) {
            set_error("osvpy_eac_render_rgba8: invalid camera");
            return -4;
        }
        osv::Mat3d mount;
        if (orientation) {
            std::copy(orientation, orientation + 9, mount.m);
        }
        const osv::Mat3d rot = mount * cam.rotation();
        const double sourcePerOutput =
            (static_cast<double>(h->frame[0].height) / 90.0) * (hfov_deg / static_cast<double>(out_w));
        const int n = std::clamp(static_cast<int>(std::lround(sourcePerOutput)), 1, 3);
        const bool narrow = h->frame[0].narrowRange;
        const float inv_y = narrow ? (1.0f / 876.0f) : (1.0f / 1023.0f);
        const float inv_c = narrow ? (1.0f / 896.0f) : (1.0f / 1023.0f);
        const float y_off = narrow ? 64.0f : 0.0f;

        const auto status = h->pool->parallelRows(static_cast<size_t>(out_h), 4, [&](size_t row) {
            uint8_t* dst = out_rgba8 + row * static_cast<size_t>(out_w) * 4u;
            for (int x = 0; x < out_w; ++x) {
                EacSample sum{0.0f, 0.0f, 0.0f};
                for (int sy = 0; sy < n; ++sy) {
                    for (int sx = 0; sx < n; ++sx) {
                        osv::Vec3d view;
                        cam.pixelToRay(x + (sx + 0.5) / n - 0.5, static_cast<double>(row) + (sy + 0.5) / n - 0.5, view);
                        const EacSample s = sample_eac(h->frame[0], h->frame[1], rot * view);
                        sum.y += s.y;
                        sum.cb += s.cb;
                        sum.cr += s.cr;
                    }
                }
                const float k = 1.0f / static_cast<float>(n * n);
                const float Y = (sum.y * k - y_off) * inv_y;
                const float Cb = (sum.cb * k - 512.0f) * inv_c;
                const float Cr = (sum.cr * k - 512.0f) * inv_c;
                dst[x * 4 + 0] = f32_to_u8(Y + 1.5748f * Cr);
                dst[x * 4 + 1] = f32_to_u8(Y - 0.187324f * Cb - 0.468124f * Cr);
                dst[x * 4 + 2] = f32_to_u8(Y + 1.8556f * Cb);
                dst[x * 4 + 3] = 255u;
            }
        });
        if (!status.ok()) {
            set_error("osvpy_eac_render_rgba8: " + status.error().message);
            return -5;
        }
        return 0;
    } catch (const std::exception& ex) {
        set_error(std::string("osvpy_eac_render_rgba8 exception: ") + ex.what());
        return -99;
    }
}

OSVPY_API void osvpy_eac_close(osvpy_eac_handle* h) {
    delete h;
}

}  // extern "C"
