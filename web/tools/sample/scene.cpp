#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <vector>
struct V { float x, y, z; };
static V mul(const float* m, V v) { return {m[0]*v.x+m[1]*v.y+m[2]*v.z, m[3]*v.x+m[4]*v.y+m[5]*v.z, m[6]*v.x+m[7]*v.y+m[8]*v.z}; }
static V mulT(const float* m, V v) { return {m[0]*v.x+m[3]*v.y+m[6]*v.z, m[1]*v.x+m[4]*v.y+m[7]*v.z, m[2]*v.x+m[5]*v.y+m[8]*v.z}; }
static V mix(V a, V b, float t) { return {a.x+(b.x-a.x)*t, a.y+(b.y-a.y)*t, a.z+(b.z-a.z)*t}; }
static const uint8_t DIGIT[10][5] = {{7,5,5,5,7},{2,6,2,2,7},{7,1,7,4,7},{7,1,7,1,7},{5,5,7,1,1},{7,4,7,1,7},{7,4,7,5,7},{7,1,2,2,2},{7,5,7,5,7},{7,5,7,1,7}};
static V scene(V d, float time) {
    const float az = std::atan2(d.x, d.y) * 57.29578f, el = std::asin(std::clamp(d.z, -1.f, 1.f)) * 57.29578f;
    V c;
    if (el >= 0) c = mix({.80f,.87f,.92f}, {.20f,.42f,.72f}, std::min(1.f, el / 60));
    else {
        const float k = 1.6f / -d.z, gx = d.x * k, gy = d.y * k;
        const int q = (int)std::floor(gx) + (int)std::floor(gy);
        const float fade = std::clamp(1 - std::hypot(gx, gy) / 22, 0.f, 1.f);
        c = mix({.45f,.46f,.44f}, (q & 1) ? V{.62f,.62f,.58f} : V{.28f,.32f,.30f}, fade);
    }
    const V sun{.5f,.64f,.58f};
    if (d.x*sun.x+d.y*sun.y+d.z*sun.z > .996f) c = {1.f,.96f,.8f};
    static const V PAINT[6] = {{.75f,.22f,.2f},{.9f,.62f,.15f},{.25f,.55f,.3f},{.15f,.5f,.6f},{.3f,.3f,.62f},{.6f,.3f,.5f}};
    for (int i = 0; i < 12; ++i) {
        float a = az - i * 30.f; a -= 360 * std::round(a / 360);
        const float dist = 6 + (i % 3) * 3, half = 57.3f * .55f / dist, low = -57.3f * std::atan(1.6f / dist), top = 57.3f * std::atan((2.5f + i % 4) / dist);
        if (std::fabs(a) < half && el > low && el < top) c = mix(PAINT[i % 6], {.05f,.05f,.05f}, .35f * (a + half) / (2 * half));
        const float u = (a + 3.6f) / .6f, v = (top + 6 - el) / .8f;
        if (u >= 0 && u < 12 && v >= 0 && v < 5) {
            const int n = i * 30, digits[3] = {n / 100, n / 10 % 10, n % 10}, col = (int)u, slot = col / 4, x = col % 4;
            if (x < 3 && (DIGIT[digits[slot]][(int)v] >> (2 - x) & 1)) c = {.08f,.08f,.1f};
        }
    }
    float a = az - (20 + time * 24); a -= 360 * std::round(a / 360);
    if (std::hypot(a, el + 6) < 3.2f) c = {.95f,.3f,.1f};
    return c;
}
int main(int argc, char** argv) {
    const int n = std::atoi(argv[2]), lensIndex = std::atoi(argv[3]);
    std::ifstream in(argv[1], std::ios::binary);
    std::vector<float> f;
    in.seekg(0, std::ios::end); const size_t bytes = in.tellg(); in.seekg(0);
    f.resize(bytes / 4); in.read((char*)f.data(), bytes);
    const float* L = f.data() + lensIndex * 20;
    const float* frames = f.data() + 40;
    const int W = (int)L[18];
    std::vector<V> ray((size_t)W * W);
#pragma omp parallel for
    for (int y = 0; y < W; ++y) for (int x = 0; x < W; ++x) {
        const float mx = (x + .5f - L[2]) / L[0], my = (y + .5f - L[3]) / L[1], r = std::hypot(mx, my);
        float t = std::min(r, 1.7f);
        for (int k = 0; k < 12; ++k) {
            const float t2 = t * t, g = t * (1 + t2 * (L[4] + t2 * (L[5] + t2 * (L[6] + t2 * (L[7] + t2 * L[8])))));
            const float dg = 1 + t2 * (3 * L[4] + t2 * (5 * L[5] + t2 * (7 * L[6] + t2 * (9 * L[7] + t2 * 11 * L[8]))));
            t -= std::clamp((g - r) / std::max(dg, .2f), -.2f, .2f);
        }
        const float s = r > 0 ? std::sin(t) / r : 0;
        ray[(size_t)y * W + x] = r > 2.0f ? V{0, 0, 0} : mulT(L + 9, {mx * s, my * s, std::cos(t)});
    }
    std::vector<uint16_t> out((size_t)W * W * 3 / 2);
    std::vector<V> rgb((size_t)W * W);
    for (int i = 0; i < n; ++i) {
        const float* R = frames + i * 9;
#pragma omp parallel for schedule(dynamic, 32)
        for (int y = 0; y < W; ++y) for (int x = 0; x < W; ++x) {
            const V d = ray[(size_t)y * W + x];
            const V c = (d.x == 0 && d.y == 0 && d.z == 0) ? V{0, 0, 0} : scene(mulT(R, d), i / 50.f);
            rgb[(size_t)y * W + x] = c;
            out[(size_t)y * W + x] = (uint16_t)std::lround((.2126f * c.x + .7152f * c.y + .0722f * c.z) * 876 + 64);
        }
#pragma omp parallel for
        for (int y = 0; y < W / 2; ++y) for (int x = 0; x < W / 2; ++x) {
            V c{0, 0, 0};
            for (int k = 0; k < 4; ++k) { const V& q = rgb[(size_t)(y * 2 + k / 2) * W + x * 2 + k % 2]; c.x += q.x / 4; c.y += q.y / 4; c.z += q.z / 4; }
            const float l = .2126f * c.x + .7152f * c.y + .0722f * c.z;
            out[(size_t)W * W + (size_t)y * W / 2 + x] = (uint16_t)std::lround((c.z - l) / 1.8556f * 896 + 512);
            out[(size_t)W * W * 5 / 4 + (size_t)y * W / 2 + x] = (uint16_t)std::lround((c.x - l) / 1.5748f * 896 + 512);
        }
        if (std::fwrite(out.data(), 2, out.size(), stdout) != out.size()) return 1;
    }
}
