const PARAMS = /* wgsl */`
struct Lens {
  fx: f32, fy: f32, cx: f32, cy: f32,
  k: array<f32, 5>,
  R: array<f32, 9>,
  thetaMax: f32,
  featherRad: f32,
  gain: array<f32, 3>,
  occlX: array<f32, 32>,
  occlY: array<f32, 32>,
  occlFeatherPx: f32,
  occlN: i32,
  width: i32,
  height: i32,
  enabled: i32,
}
struct Curve {
  xShift: f32, yShift: f32, scale: f32, slope: f32, slope2: f32, intercept: f32,
  midGrayScaling: f32, cutAt: f32, cutMode: i32,
}
struct Look {
  id: i32,
  knots: i32,
  toLook: array<f32, 9>,
  shaper: Curve,
  shaperLin0: f32,
  shaperCodePerLin0: f32,
  tone: array<f32, 17>,
  toneSlope: array<f32, 17>,
  hueStart: f32, hueWidth: f32, hueAmount: f32, hueExponent: f32,
  display: array<f32, 9>,
  gamutThreshold: array<f32, 3>,
  gamutScale: array<f32, 3>,
  gamutPower: f32,
}
struct Color {
  enabled: i32,
  inputEncoding: i32,
  curve: Curve,
  nativeToWorking: array<f32, 9>,
  workingToOutput: array<f32, 9>,
  sceneScale: f32,
  exposureGain: f32,
  transfer: i32,
  peakNits: f32,
  ootfGamma: f32,
  sdrPeakNits: f32,
  yuvBlack: f32,
  yuvScaleY: f32,
  yuvScaleC: f32,
  yuvToRgb: array<f32, 9>,
  bitDepth: i32,
  look: Look,
  hdrPeakNits: f32, hdrPeakSrcCode: f32, hdrPeakMaxLum: f32, hdrPeakKnee: f32,
  hdrToneMode: i32,
  hdrToneM2: f32, hdrToneS2: f32, hdrToneG: f32, hdrToneT1: f32, hdrToneCapNits: f32,
}
struct Params {
  outW: i32, outH: i32, mode: i32, projection: i32, layout_: i32,
  focalPx: f32, tanHalfH: f32, tanHalfV: f32, eyeOffset: f32,
  Rout: array<f32, 9>,
  lens: array<Lens, 2>,
  blendEnabled: i32, seamShiftEnabled: i32, seamColumns: i32, outputAlphaCoverage: i32,
  warpEnabled: i32, warpW: i32, warpH: i32,
  warpLatMinRad: f32, warpLatMaxRad: f32, warpSinLatLo: f32, warpSinLatHi: f32,
  color: Color,
}
@group(0) @binding(0) var<storage, read> p: Params;
@group(0) @binding(1) var outTex: texture_storage_2d<rgba8unorm, write>;
`

const EXTERNAL = (sideBySide, gamma22) => /* wgsl */`
@group(0) @binding(2) var ext0: texture_external;
${sideBySide ? '' : '@group(0) @binding(3) var ext1: texture_external;'}
fn loadRaw(lens: i32, at: vec2i) -> vec3f {
  ${sideBySide
    ? 'return textureLoad(ext0, vec2i(at.x + lens * p.lens[0].width, at.y)).rgb;'
    : 'if (lens == 0) { return textureLoad(ext0, at).rgb; } return textureLoad(ext1, at).rgb;'}
}
fn loadRgb(lens: i32, at: vec2i) -> vec3f {
  let c = loadRaw(lens, at);
  ${gamma22 ? `let linear = select(pow((max(c, vec3f(0.0)) + 0.055) / 1.055, vec3f(2.4)), c / 12.92, c <= vec3f(0.04045));
  return round(pow(max(linear, vec3f(0.0)), vec3f(1.0 / 2.2)) * 255.0) / 255.0;` : 'return c;'}
}
fn fetchY(lens: i32, at: vec2i) -> f32 {
  let y = dot(loadRgb(lens, at), vec3f(0.2126, 0.7152, 0.0722)) * 876.0 + 64.0;
  return ${gamma22 ? 'y * 256.0 / 255.0' : 'round(y)'};
}
fn fetchC(lens: i32, at: vec2i) -> vec2f {
  let c = ${gamma22 ? '(loadRgb(lens, at * 2) + loadRgb(lens, at * 2 + vec2i(0, 1)) + loadRgb(lens, at * 2 + vec2i(1, 0)) + loadRgb(lens, at * 2 + vec2i(1, 1))) * 0.25' : 'loadRgb(lens, at * 2)'};
  let y = dot(c, vec3f(0.2126, 0.7152, 0.0722));
  let uv = vec2f((c.b - y) / 1.8556, (c.r - y) / 1.5748) * 896.0 + 512.0;
  return ${gamma22 ? 'uv * 256.0 / 255.0' : 'round(uv)'};
}
`

const PLANES = (sideBySide, interleaved, scale) => /* wgsl */`
@group(0) @binding(2) var y0: texture_2d<u32>;
@group(0) @binding(3) var u0: texture_2d<u32>;
${interleaved ? '' : '@group(0) @binding(4) var v0: texture_2d<u32>;'}
${sideBySide ? '' : `
@group(0) @binding(5) var y1: texture_2d<u32>;
@group(0) @binding(6) var u1: texture_2d<u32>;
${interleaved ? '' : '@group(0) @binding(7) var v1: texture_2d<u32>;'}`}
fn fetchY(lens: i32, at: vec2i) -> f32 {
  ${sideBySide
    ? `return f32(textureLoad(y0, vec2i(at.x + lens * p.lens[0].width, at.y), 0).r) * ${scale};`
    : `if (lens == 0) { return f32(textureLoad(y0, at, 0).r) * ${scale}; } return f32(textureLoad(y1, at, 0).r) * ${scale};`}
}
fn fetchC(lens: i32, at: vec2i) -> vec2f {
  ${[0, 1].map(i => {
    const n = sideBySide ? 0 : i
    const q = sideBySide ? 'vec2i(at.x + lens * p.lens[0].width / 2, at.y)' : 'at'
    const read = interleaved ? `vec2f(textureLoad(u${n}, ${q}, 0).rg)` : `vec2f(f32(textureLoad(u${n}, ${q}, 0).r), f32(textureLoad(v${n}, ${q}, 0).r))`
    return i === 0 && !sideBySide ? `if (lens == 0) { return ${read} * ${scale}; }` : i === 1 ? `return ${read} * ${scale};` : ''
  }).join('\n  ')}
}
`

const BODY = /* wgsl */`
const PI = 3.14159265358979323846;
const LUMA2020 = vec3f(0.2627, 0.6780, 0.0593);

fn mulA(m: array<f32, 9>, v: vec3f) -> vec3f {
  return vec3f(m[0] * v.x + m[1] * v.y + m[2] * v.z, m[3] * v.x + m[4] * v.y + m[5] * v.z, m[6] * v.x + m[7] * v.y + m[8] * v.z);
}
fn smooth01(x: f32) -> f32 {
  let t = clamp(x, 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}
fn thetaD(i: i32, t: f32) -> f32 {
  let t2 = t * t;
  let t4 = t2 * t2;
  let t8 = t4 * t4;
  return t * (1.0 + p.lens[i].k[0] * t2 + p.lens[i].k[1] * t4 + p.lens[i].k[2] * (t4 * t2) + p.lens[i].k[3] * t8 + p.lens[i].k[4] * (t8 * t2));
}
fn occlusion(i: i32, q: vec2f) -> f32 {
  let n = p.lens[i].occlN;
  if (n < 3) { return 1.0; }
  var inside = false;
  var best = 3.4e38;
  var b = vec2f(p.lens[i].occlX[n - 1], p.lens[i].occlY[n - 1]);
  for (var k = 0; k < n; k++) {
    let a = vec2f(p.lens[i].occlX[k], p.lens[i].occlY[k]);
    if ((a.y > q.y) != (b.y > q.y)) {
      if (q.x < b.x + (q.y - b.y) * (a.x - b.x) / (a.y - b.y)) { inside = !inside; }
    }
    let e = a - b;
    let len2 = dot(e, e);
    var t = 0.0;
    if (len2 > 0.0) { t = clamp(dot(q - b, e) / len2, 0.0, 1.0); }
    let d = b + t * e - q;
    best = min(best, dot(d, d));
    b = a;
  }
  if (inside) { return 0.0; }
  if (p.lens[i].occlFeatherPx <= 0.0) { return 1.0; }
  return clamp(sqrt(best) / p.lens[i].occlFeatherPx, 0.0, 1.0);
}
fn lumaAt(i: i32, at: vec2i) -> f32 {
  return fetchY(i, clamp(at, vec2i(0), vec2i(p.lens[i].width - 1, p.lens[i].height - 1)));
}
fn chromaAt(i: i32, at: vec2i) -> vec2f {
  return fetchC(i, clamp(at, vec2i(0), vec2i((p.lens[i].width + 1) / 2 - 1, (p.lens[i].height + 1) / 2 - 1)));
}
fn sampleYuv(i: i32, q: vec2f) -> vec3f {
  let f = q - 0.5;
  let fl = floor(f);
  let a = vec2i(fl);
  let t = f - fl;
  let y = mix(mix(lumaAt(i, a), lumaAt(i, a + vec2i(1, 0)), t.x), mix(lumaAt(i, a + vec2i(0, 1)), lumaAt(i, a + vec2i(1, 1)), t.x), t.y);
  let g = vec2f(q.x * 0.5 + 0.25, q.y * 0.5) - 0.5;
  let gl = floor(g);
  let b = vec2i(gl);
  let s = g - gl;
  let c = mix(mix(chromaAt(i, b), chromaAt(i, b + vec2i(1, 0)), s.x), mix(chromaAt(i, b + vec2i(0, 1)), chromaAt(i, b + vec2i(1, 1)), s.x), s.y);
  return vec3f(y, c);
}
fn hlgOetf(x: f32) -> f32 {
  let e = max(x, 0.0);
  if (e <= 1.0 / 12.0) { return sqrt(3.0 * e); }
  return 0.17883277 * log(max(12.0 * e - 0.28466892, 1e-12)) + 0.55991073;
}
fn hlgInverse(x: f32) -> f32 {
  let e = max(x, 0.0);
  if (e <= 0.5) { return e * e / 3.0; }
  return (exp2((e - 0.55991073) / 0.17883277 * 1.4426950408889634) + 0.28466892) / 12.0;
}
fn pqInverse(nits: f32) -> f32 {
  let y = pow(saturate(nits / 10000.0), 0.1593017578125);
  return pow((0.8359375 + 18.8515625 * y) / (1.0 + 18.6875 * y), 78.84375);
}
fn oetf709(x: f32) -> f32 {
  let e = saturate(x);
  if (e < 0.018) { return 4.5 * e; }
  return 1.099 * pow(e, 0.45) - 0.099;
}
fn inverse709(x: f32) -> f32 {
  let v = saturate(x);
  if (v < 0.081) { return v / 4.5; }
  return pow((v + 0.099) / 1.099, 1.0 / 0.45);
}
fn curveCut(c: Curve) -> f32 {
  if (c.cutMode == 1) {
    let d = c.slope2 - c.slope;
    if (abs(d) > 1e-12) { return c.intercept / d; }
  }
  return c.cutAt;
}
fn dlogmToLinear(code: f32) -> f32 {
  let c = p.color.curve;
  let t = exp2(c.scale * code + c.yShift) + c.xShift;
  return select(t * c.slope2, t * c.slope + c.intercept, t < curveCut(c)) * c.midGrayScaling;
}
fn dlogmToCode(c: Curve, lin: f32) -> f32 {
  if (abs(c.midGrayScaling) < 1e-30 || abs(c.scale) < 1e-12 || abs(c.slope) < 1e-12 || abs(c.slope2) < 1e-12) { return 0.0; }
  let pw = lin / c.midGrayScaling;
  var t = (pw - c.intercept) / c.slope;
  if (!(t < curveCut(c))) { t = pw / c.slope2; }
  return (log2(max(t - c.xShift, 1e-30)) - c.yShift) / c.scale;
}
fn lookShaper(x: f32) -> f32 {
  if (x >= p.color.look.shaperLin0) { return dlogmToCode(p.color.look.shaper, x); }
  return (x - p.color.look.shaperLin0) * p.color.look.shaperCodePerLin0;
}
fn lookTone(u: f32) -> f32 {
  let n = clamp(p.color.look.knots, 2, 17);
  if (u <= 0.0) { return p.color.look.tone[0] + p.color.look.toneSlope[0] * u; }
  if (u >= 1.0) { return p.color.look.tone[n - 1] + p.color.look.toneSlope[n - 1] * (u - 1.0); }
  let h = 1.0 / f32(n - 1);
  let s = clamp(u * f32(n - 1), 0.0, f32(n - 1));
  let i = clamp(i32(floor(s)), 0, n - 2);
  let t = s - f32(i);
  let t2 = t * t;
  let t3 = t2 * t;
  return (2.0 * t3 - 3.0 * t2 + 1.0) * p.color.look.tone[i] + (t3 - 2.0 * t2 + t) * h * p.color.look.toneSlope[i] +
    (-2.0 * t3 + 3.0 * t2) * p.color.look.tone[i + 1] + (t3 - t2) * h * p.color.look.toneSlope[i + 1];
}
fn lookApply(v: vec3f) -> vec3f {
  let x = mulA(p.color.look.toLook, v);
  var y = vec3f(lookTone(lookShaper(x.r)), lookTone(lookShaper(x.g)), lookTone(lookShaper(x.b)));
  if (p.color.look.hueAmount > 0.0) {
    let peak = max(max(x.r, x.g), x.b);
    if (peak > 1e-9) {
      let peakTone = lookTone(lookShaper(peak));
      let a = smooth01((peakTone - p.color.look.hueStart) / max(p.color.look.hueWidth, 1e-6)) * p.color.look.hueAmount;
      if (a > 0.0) { y += a * (peakTone * pow(saturate(x / peak), vec3f(p.color.look.hueExponent)) - y); }
    }
  }
  var o = mulA(p.color.look.display, y);
  let ach = max(max(o.r, o.g), o.b);
  if (ach > 1e-6) {
    let power = max(p.color.look.gamutPower, 1.0);
    for (var i = 0; i < 3; i++) {
      var d = (ach - o[i]) / ach;
      let thr = p.color.look.gamutThreshold[i];
      if (d > thr) {
        let e = (d - thr) / max(p.color.look.gamutScale[i], 1e-6);
        d = thr + (d - thr) / pow(1.0 + pow(e, power), 1.0 / power);
      }
      o[i] = ach - d * ach;
    }
  }
  return saturate(o);
}
fn peakRolloff(code: f32) -> f32 {
  let src = p.color.hdrPeakSrcCode;
  let maxLum = p.color.hdrPeakMaxLum;
  let ks = p.color.hdrPeakKnee;
  if (!(p.color.hdrPeakNits > 0.0) || !(src > 1e-6) || !(maxLum > 0.0 && maxLum < 1.0) || !(ks < maxLum)) { return code; }
  let e1 = code / src;
  if (!(e1 > ks)) { return code; }
  let u = 1.0 - (min(e1, 1.0) - ks) / (1.0 - ks);
  return min(ks + (maxLum - ks) * (1.0 - u * u * u), maxLum) * src;
}
fn pqOut(nits: vec3f) -> vec3f {
  return vec3f(peakRolloff(saturate(pqInverse(nits.r))), peakRolloff(saturate(pqInverse(nits.g))), peakRolloff(saturate(pqInverse(nits.b))));
}
fn hlgOut(v: vec3f) -> vec3f {
  return saturate(vec3f(hlgOetf(v.r), hlgOetf(v.g), hlgOetf(v.b)));
}
fn toneCurve(v: f32) -> f32 {
  let x = clamp(v, 0.0, 1e30);
  let f = p.color.hdrToneM2 * pow(x / (x + p.color.hdrToneS2), p.color.hdrToneG);
  return 100.0 * max(f * f / (f + p.color.hdrToneT1), 0.0);
}
fn toneActive() -> bool {
  return (p.color.hdrToneMode == 1 || p.color.hdrToneMode == 2) && p.color.inputEncoding == 0 && p.color.transfer <= 1 &&
    p.color.hdrToneM2 > 0.0 && p.color.hdrToneS2 > 0.0 && p.color.hdrToneG > 0.0 && p.color.hdrToneT1 >= 0.0 && p.color.hdrToneCapNits > 0.0;
}
fn toneApply(working: vec3f) -> vec3f {
  let cap = vec3f(p.color.hdrToneCapNits);
  var nits: vec3f;
  if (p.color.hdrToneMode == 2) {
    let c = clamp(working, vec3f(0.0), vec3f(1e30));
    let y = dot(LUMA2020, c);
    if (y > 1e-9) { nits = min(c * (toneCurve(y) / y), cap); }
  } else {
    nits = min(vec3f(toneCurve(working.r), toneCurve(working.g), toneCurve(working.b)), cap);
  }
  let disp = max(mulA(p.color.workingToOutput, nits), vec3f(0.0));
  if (p.color.transfer == 1) { return pqOut(disp); }
  let peak = select(1000.0, p.color.peakNits, p.color.peakNits > 0.0);
  let gamma = select(1.2, p.color.ootfGamma, p.color.ootfGamma > 0.0);
  let fd = disp / peak;
  let yd = dot(LUMA2020, fd);
  var s = 0.0;
  if (yd > 0.0) { s = pow(yd, (1.0 - gamma) / gamma); }
  return hlgOut(fd * s);
}
fn codeToLinear(c: vec3f) -> vec3f {
  if (p.color.enabled == 0) { return c; }
  if (p.color.inputEncoding == 1) {
    let inv = select(1.0, 1.0 / p.color.sceneScale, p.color.sceneScale > 1e-12);
    return vec3f(hlgInverse(c.r), hlgInverse(c.g), hlgInverse(c.b)) * inv;
  }
  if (p.color.inputEncoding == 2) { return vec3f(inverse709(c.r), inverse709(c.g), inverse709(c.b)); }
  return vec3f(dlogmToLinear(c.r), dlogmToLinear(c.g), dlogmToLinear(c.b));
}
fn linearToOutput(lin: vec3f) -> vec3f {
  if (p.color.enabled == 0 || p.color.transfer == 4) { return lin; }
  var w = mulA(p.color.nativeToWorking, lin) * p.color.exposureGain;
  if (p.color.transfer == 3) { return mulA(p.color.workingToOutput, w); }
  if (p.color.transfer == 2) {
    if (p.color.inputEncoding == 2) {
      let t = mulA(p.color.workingToOutput, w);
      return vec3f(oetf709(t.r), oetf709(t.g), oetf709(t.b));
    }
    if (p.color.look.id == 1) { return lookApply(w); }
  }
  if (toneActive()) { return toneApply(w); }
  w = max(w * p.color.sceneScale, vec3f(0.0));
  if (p.color.transfer == 1) {
    let ys = dot(LUMA2020, w);
    var mult = 0.0;
    if (ys > 0.0) { mult = p.color.peakNits * pow(ys, p.color.ootfGamma - 1.0); }
    return pqOut(max(mulA(p.color.workingToOutput, max(mult * w, vec3f(0.0))), vec3f(0.0)));
  }
  return hlgOut(mulA(p.color.workingToOutput, w));
}
fn yuvToCode(v: vec3f) -> vec3f {
  let mid = f32(1u << u32(p.color.bitDepth - 1));
  let n = vec3f((v.x - p.color.yuvBlack) * p.color.yuvScaleY, (v.y - mid) * p.color.yuvScaleC, (v.z - mid) * p.color.yuvScaleC);
  return saturate(mulA(p.color.yuvToRgb, n));
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let at = vec2i(id.xy);
  if (at.x >= p.outW || at.y >= p.outH) { return; }
  let size = vec2f(f32(p.outW), f32(p.outH));
  let nx = f32(at.x) + 0.5 - 0.5 * size.x;
  let ny = 0.5 * size.y - (f32(at.y) + 0.5);
  let view = normalize(vec3f(nx / (0.5 * size.x) * p.tanHalfH, 1.0, ny / (0.5 * size.y) * p.tanHalfV));
  let body = mulA(p.Rout, view);
  var w = vec2f(0.0);
  var uv: array<vec2f, 2>;
  var hit = vec2<bool>(false);
  for (var i = 0; i < 2; i++) {
    if (p.lens[i].enabled == 0) { continue; }
    let d = mulA(p.lens[i].R, body);
    let rho = sqrt(d.x * d.x + d.y * d.y);
    let theta = atan2(rho, d.z);
    if (theta > p.lens[i].thetaMax) { continue; }
    let rd = thetaD(i, theta);
    var q = vec2f(p.lens[i].cx, p.lens[i].cy);
    if (rho > 0.0) { q += vec2f(p.lens[i].fx, p.lens[i].fy) * rd * (d.xy / rho); }
    if (q.x < 0.0 || q.y < 0.0 || q.x >= f32(p.lens[i].width) || q.y >= f32(p.lens[i].height)) { continue; }
    uv[i] = q;
    hit[i] = true;
    var f = 1.0;
    if (p.lens[i].featherRad > 0.0) { f = smooth01((p.lens[i].thetaMax - theta) / p.lens[i].featherRad); }
    w[i] = f * occlusion(i, q);
  }
  if (p.blendEnabled == 0) {
    if (w.x >= w.y) { w.y = 0.0; } else { w.x = 0.0; }
  }
  var sum = w.x + w.y;
  if (sum <= 1e-4) {
    for (var i = 0; i < 2; i++) {
      if (hit[i] && occlusion(i, uv[i]) > 0.0) { w[i] = 1e-3; }
    }
    sum = w.x + w.y;
  }
  if (sum <= 1e-4) {
    textureStore(outTex, at, vec4f(0.0, 0.0, 0.0, 1.0));
    return;
  }
  var acc = vec3f(0.0);
  for (var i = 0; i < 2; i++) {
    if (w[i] <= 0.0) { continue; }
    let code = yuvToCode(sampleYuv(i, uv[i]));
    if (p.color.transfer == 4) { acc += code * w[i]; } else { acc += codeToLinear(code) * w[i]; }
  }
  textureStore(outTex, at, vec4f(linearToOutput(acc / sum), 1.0));
}
`

export const shaderFor = ({ source, sideBySide, interleaved, scale, gamma22 }) =>
  PARAMS + (source === 'external' ? EXTERNAL(sideBySide, gamma22) : PLANES(sideBySide, interleaved, scale)) + BODY
