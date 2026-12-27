#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
: "${EMSDK:?Set EMSDK to the emsdk folder}"
export EMSDK EM_CONFIG=${EM_CONFIG:-$EMSDK/.emscripten}
CXX="$EMSDK/upstream/emscripten/em++"
[ -d .openosv/include ] || ./scripts/fetch.sh
S=.openosv/src/osv
B=.build
mkdir -p "$B" wasm
SOURCES=(native/web.cpp native/Log.cpp "$S"/core/{MappedFile,ThreadPool}.cpp "$S"/container/*.cpp "$S"/color/*.cpp "$S"/geom/*.cpp
  "$S"/render/{RenderParamsBuilder,Flare,LensShading,PhotoSeam,SeamTools}.cpp)
for f in "$S"/meta/*.cpp; do [ "$(basename "$f")" = MetaJson.cpp ] || SOURCES+=("$f"); done
FLAGS="-std=c++20 -Oz -flto -fexceptions -ffp-contract=off -I.openosv/include -Inative"
export CXX FLAGS B
printf '%s\n' "${SOURCES[@]}" | xargs -P "${JOBS:-12}" -I{} bash -c '
  o="$B/$(echo "$1" | tr / _).o"
  [ "$o" -nt "$1" ] && exit 0
  $CXX $FLAGS -c "$1" -o "$o"' _ {}
OBJS=(); for f in "${SOURCES[@]}"; do OBJS+=("$B/$(echo "$f" | tr / _).o"); done
"$CXX" $FLAGS "${OBJS[@]}" -o wasm/osv.js --no-entry \
  -sMODULARIZE -sEXPORT_ES6 -sENVIRONMENT=web,worker,node -sALLOW_MEMORY_GROWTH -sFILESYSTEM=0 -sSTACK_SIZE=1MB \
  -sEXPORTED_FUNCTIONS=_malloc,_free -sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAPF64,UTF8ToString,stringToNewUTF8
ls -l wasm; gzip -9c wasm/osv.wasm | wc -c
