#include "osv/color/AutoDetect.h"
#include "osv/color/ColorParams.h"
#include "osv/container/OsvFile.h"
#include "osv/core/Log.h"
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
#include "osv/render/RenderParamsBuilder.h"
#include "osv/video/PlanarFrame.h"

#include <emscripten/emscripten.h>

#include <cstddef>
#include <cstring>
#include <format>
#include <memory>
#include <optional>
#include <string>
#include <vector>

namespace {

std::string g_text;

int fail(int code, std::string text) {
    g_text = std::move(text);
    return code;
}

std::string quote(const std::string& s) {
    std::string out = "\"";
    for (const char c : osv::log::safe(s)) {
        if (c == '"' || c == '\\') out.push_back('\\');
        out.push_back(c == '\t' ? ' ' : c);
    }
    return out + "\"";
}

std::string codecString(const osv::TrackInfo& t) {
    if (const osv::HevcConfig* h = t.hevc()) {
        std::uint32_t rev = 0;
        for (int i = 0; i < 32; ++i) {
            if (h->generalProfileCompatibilityFlags & (1u << i)) rev |= 1u << (31 - i);
        }
        std::string s = t.sampleEntry.str() + ".";
        if (h->generalProfileSpace) s.push_back(static_cast<char>('A' + h->generalProfileSpace - 1));
        s += std::format("{}.{:X}.{}{}", h->generalProfileIdc, rev, h->generalTierFlag ? 'H' : 'L', h->generalLevelIdc);
        std::uint64_t flags = h->generalConstraintIndicatorFlags & 0xFFFFFFFFFFFFull;
        for (int byte = 5; flags != 0 && byte >= 0; --byte) {
            s += std::format(".{:X}", (flags >> (8 * byte)) & 0xFF);
            flags &= (1ull << (8 * byte)) - 1;
        }
        return s;
    }
    if (const osv::AvcConfig* a = t.avc()) {
        return std::format("avc1.{:02x}{:02x}{:02x}", a->avcProfileIndication, a->profileCompatibility, a->avcLevelIndication);
    }
    return "";
}

struct Clip {
    osv::OsvFile file;
    osv::meta::MetadataTrack track;
    osv::meta::FormatInfo format;
    osv::geom::LensRig rig;
    osv::geom::BlendParams blend;
    osv::color::InputEncoding input = osv::color::InputEncoding::DLogM;
    OsvColorParams color{};
    std::optional<osv::geom::AttitudeTrack> attitude;
    osv::geom::StabilizationParams stab;
    std::vector<osv::Quatd> smoothed;
    osv::Quatd reference;
    OsvRenderParams params{};
    std::vector<double> table;
    std::vector<std::uint8_t> description;
};

osv::Mat3d stabilizationFor(const Clip& c, std::uint32_t frame) {
    if (!c.attitude || c.stab.mode == osv::geom::StabilizationMode::Off) {
        return c.stab.mount;
    }
    double tUs = c.attitude->beginUs();
    auto fm = c.track.frame(frame);
    if (fm.ok()) {
        tUs = static_cast<double>(fm.value().timestampUs);
    } else if (c.format.fps > 0.0) {
        tUs += static_cast<double>(frame) * 1e6 / c.format.fps;
    }
    std::optional<osv::Quatd> smoothed;
    if (osv::geom::stabilizationUsesSmoothing(c.stab.mode) && frame < c.smoothed.size()) {
        smoothed = c.smoothed[frame];
    }
    return osv::geom::stabilizationBodyFromWorld(c.attitude->worldFromBody(tUs), c.stab, c.reference,
                                                 c.attitude->worldUp(), smoothed);
}

}

extern "C" {

EMSCRIPTEN_KEEPALIVE const char* osvweb_text() { return g_text.c_str(); }

EMSCRIPTEN_KEEPALIVE Clip* osvweb_open(const std::uint8_t* data, std::size_t size) {
    auto c = std::make_unique<Clip>();
    auto file = osv::OsvFile::fromBuffer(std::vector<std::uint8_t>(data, data + size));
    if (!file.ok()) {
        fail(0, file.error().message);
        return nullptr;
    }
    c->file = std::move(file.value());
    return c.release();
}

EMSCRIPTEN_KEEPALIVE void osvweb_close(Clip* c) { delete c; }

EMSCRIPTEN_KEEPALIVE void osvweb_tracks(Clip* c) {
    g_text = "[";
    for (const osv::TrackInfo& t : c->file.movie().tracks) {
        if (g_text.size() > 1) g_text += ",";
        g_text += std::format(R"({{"id":{},"kind":{},"codec":{},"width":{},"height":{},"timescale":{},"samples":{}}})", t.trackId,
                              quote(osv::trackKindName(t.kind)), quote(codecString(t)), t.codedWidth(), t.codedHeight(),
                              t.timescale, t.samples.count());
    }
    g_text += "]";
}

EMSCRIPTEN_KEEPALIVE const double* osvweb_sample_table(Clip* c, std::uint32_t trackId) {
    const osv::TrackInfo* t = c->file.track(trackId);
    if (!t) return nullptr;
    c->table.clear();
    c->table.reserve(t->samples.count() * 4u);
    for (std::uint32_t i = 0; i < t->samples.count(); ++i) {
        c->table.push_back(static_cast<double>(t->samples.sampleOffset(i)));
        c->table.push_back(static_cast<double>(t->samples.sampleSize(i)));
        c->table.push_back(static_cast<double>(t->samples.sampleDts(i)) / t->timescale);
        c->table.push_back(t->samples.isSync(i) ? 1.0 : 0.0);
    }
    return c->table.data();
}

EMSCRIPTEN_KEEPALIVE const std::uint8_t* osvweb_description(Clip* c, std::uint32_t trackId) {
    const osv::TrackInfo* t = c->file.track(trackId);
    c->description.clear();
    if (t && t->hevc()) c->description = t->hevc()->raw.toVector();
    if (t && t->avc()) c->description = t->avc()->raw.toVector();
    return c->description.data();
}

EMSCRIPTEN_KEEPALIVE std::size_t osvweb_description_size(Clip* c) { return c->description.size(); }

EMSCRIPTEN_KEEPALIVE void osvweb_put_sample(Clip* c, std::uint32_t trackId, std::uint32_t index, const std::uint8_t* data,
                                           std::size_t size) {
    c->file.putSample(trackId, index, std::vector<std::uint8_t>(data, data + size));
}

EMSCRIPTEN_KEEPALIVE int osvweb_setup(Clip* c) {
    auto track = osv::meta::MetadataTrack::load(c->file);
    if (!track.ok()) return fail(-3, track.error().message);
    c->track = std::move(track.value());

    auto format = osv::meta::FormatDetector::detect(c->file, &c->track);
    if (!format.ok()) return fail(-4, format.error().message);
    c->format = std::move(format.value());
    if (!c->track.hasCalibration()) return fail(-5, "clip carries no lens calibration");
    if (!c->format.dualFisheye) return fail(-5, "clip does not hold two lens pictures");

    auto selected = osv::meta::CalibrationSelector::choose(c->track.stream(), osv::meta::CalibrationChoice::Auto, {}, nullptr);
    if (!selected.ok()) return fail(-6, selected.error().message);
    const auto selection = std::move(selected.value());

    const double calFx = 0.5 * (selection.set.slave.fx + selection.set.master.fx);
    auto scale = osv::geom::StreamScaling::derive(static_cast<int>(c->format.lensW()), static_cast<int>(c->format.lensH()),
                                                  static_cast<int>(c->format.sensorW), static_cast<int>(c->format.sensorH),
                                                  c->format.digitalFocalLength, calFx, std::nullopt, nullptr);
    if (!scale.ok()) return fail(-7, scale.error().message);

    double lensFov = 195.18;
    auto rig = osv::geom::LensRig::build(selection.set, scale.value(), osv::geom::FocalSource::DigitalFocalLength,
                                         c->format.digitalFocalLength, osv::geom::ExtrinsicConvention{}, lensFov);
    if (!rig.ok()) return fail(-8, rig.error().message);
    c->rig = std::move(rig.value());
    if (selection.protectorCorrection) {
        auto fold = osv::geom::applyLensProtector(c->rig, osv::geom::ProtectorDirection::Forward, lensFov);
        if (fold.ok()) lensFov = fold.value().lensFovDeg;
    }
    c->blend.lensFovDeg = lensFov;
    c->blend.featherDeg = 4.0;
    c->blend.useOcclusionMask = true;
    c->input = osv::color::inputEncodingForColorMode(c->format.colorMode);
    c->stab.mount = osv::geom::productMount(c->track.schema());

    const bool colorKnown = c->format.colorMode == osv::meta::ColorMode::HLG ||
                            c->format.colorMode == osv::meta::ColorMode::Normal ||
                            c->format.colorMode == osv::meta::ColorMode::DLogM;
    g_text = std::format(
        R"({{"camera":{},"mode":{},"colorMode":{},"colorKnown":{},"sideBySide":{},"lensWidth":{},"lensHeight":{},"fps":{},"bitDepth":{},"slaveTrack":{},"masterTrack":{},"metaTrack":{},"paramsSize":{},"colorOffset":{}}})",
        quote(c->format.cameraModel), quote(osv::meta::modeName(c->format.mode)),
        quote(osv::meta::colorModeName(c->format.colorMode)), colorKnown, c->format.sideBySideProxy, c->format.lensW(),
        c->format.lensH(), c->format.fps, c->format.bitDepth, c->format.videoTrackIds[0], c->format.videoTrackIds[1],
        c->track.trackId(), sizeof(OsvRenderParams), offsetof(OsvRenderParams, color));
    return 0;
}

EMSCRIPTEN_KEEPALIVE int osvweb_color(Clip* c, const char* name) {
    osv::color::OutputTransfer transfer = osv::color::OutputTransfer::Rec709;
    if (!osv::color::parseOutputTransfer(name, transfer)) return fail(-10, std::string("unknown color: ") + name);
    c->color = osv::color::makeColorParams(osv::color::DlogMFit::DjiRefit, transfer, 0.0f, c->input, true,
                                           osv::video::kDecodedSampleBits, nullptr, osv::color::kBt2408SceneScale,
                                           osv::color::kDefaultLook, osv::color::kDefaultHdrPeakNits,
                                           osv::color::kDefaultHdrTone);
    return 0;
}

EMSCRIPTEN_KEEPALIVE int osvweb_stab(Clip* c, const char* name) {
    using Mode = osv::geom::StabilizationMode;
    const std::string key = name;
    Mode mode = Mode::Off;
    if (key == "horizon") mode = Mode::HorizonLock;
    else if (key == "full") mode = Mode::Full;
    else if (key == "smooth") mode = Mode::Smooth;
    else if (key == "smooth-horizon") mode = Mode::SmoothLevel;
    else if (key != "off") return fail(-11, "unknown stab mode: " + key);
    c->stab.mode = mode;
    c->stab.mount = osv::geom::productMount(c->track.schema());
    if (mode == Mode::Off) return 0;
    if (!osv::geom::attitudeReadingVerified(c->track.schema())) return fail(-12, "no verified attitude for this camera");
    if (!c->attitude) {
        osv::geom::AttitudeTrack::Options opt;
        osv::geom::ConventionProbe::autoDetect(c->track).applyTo(opt);
        opt.vibrationCutoffHz = osv::geom::captureMatchedCutoffHz(c->track.clip(), osv::geom::kStabilisationVibrationCutoffHz);
        auto att = osv::geom::AttitudeTrack::build(c->track, opt);
        if (!att.ok()) return fail(-12, att.error().message);
        if (att.value().sampleCount() == 0) return fail(-12, "clip has no attitude samples");
        c->attitude = std::move(att.value());
        c->reference = c->attitude->worldFromBody(c->attitude->beginUs());
        c->file.dropSamples();
    }
    auto perFrame = c->attitude->perFrame(c->track);
    c->stab.mount = osv::geom::levellingMount(perFrame, c->attitude->worldUp());
    if (osv::geom::stabilizationUsesSmoothing(mode)) {
        c->smoothed = osv::geom::Smoother(c->stab.smoothSigmaFrames).smooth(perFrame);
    }
    return 0;
}

EMSCRIPTEN_KEEPALIVE const OsvRenderParams* osvweb_params(Clip* c, std::uint32_t frame, int w, int h, double yaw, double pitch,
                                                         double roll, double fov) {
    osv::geom::VirtualCamera cam;
    cam.projection = osv::geom::Projection::Rectilinear;
    cam.w = w;
    cam.h = h;
    cam.yawDeg = yaw;
    cam.pitchDeg = pitch;
    cam.rollDeg = roll;
    cam.hfovDeg = fov;
    auto params = osv::render::RenderParamsBuilder()
                      .rig(c->rig)
                      .camera(cam)
                      .stabilization(stabilizationFor(*c, frame))
                      .blend(c->blend, true)
                      .color(c->color)
                      .buildParams();
    if (!params.ok()) {
        fail(0, params.error().message);
        return nullptr;
    }
    c->params = params.value();
    return &c->params;
}

}
