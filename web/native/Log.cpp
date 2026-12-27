#include "osv/core/Log.h"

#include <cstdio>

namespace osv::log {

namespace {
Level g_level = Level::Warn;
Sink g_sink = nullptr;
void* g_user = nullptr;
}

void setSink(Sink sink, void* user) noexcept {
    g_sink = sink;
    g_user = user;
}

void setLevel(Level level) { g_level = level; }

Level level() { return g_level; }

bool enabled(Level level) { return level != Level::Off && static_cast<int>(level) >= static_cast<int>(g_level); }

void message(Level level, std::string_view text) {
    if (g_sink) {
        g_sink(level, text, g_user);
        return;
    }
    std::fprintf(stderr, "[osv] %.*s\n", static_cast<int>(text.size()), text.data());
}

std::string safe(std::string_view text) {
    std::string out;
    for (const char c : text) {
        const unsigned char u = static_cast<unsigned char>(c);
        out.push_back((u >= 0x80 || (u < 0x20 && u != '\t')) ? '?' : c);
    }
    return out;
}

}
