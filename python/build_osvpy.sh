#!/usr/bin/env bash
set -euo pipefail

src="$(cd "$(dirname "$0")/.." && pwd)"
out="${1:-$src/build/osvpy-linux/bin}"
bld="$src/build/linux-opencl"
installed="$src/vcpkg_installed"
triplet=x64-linux-openosv

: "${VCPKG_ROOT:?Set VCPKG_ROOT to a microsoft/vcpkg checkout}"
for tool in cmake ninja g++; do
    command -v "$tool" >/dev/null || { echo "Missing tool: $tool" >&2; exit 1; }
done

cmake -S "$src" -B "$bld" -G Ninja \
    -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_TOOLCHAIN_FILE="$VCPKG_ROOT/scripts/buildsystems/vcpkg.cmake" \
    -DVCPKG_TARGET_TRIPLET="$triplet" \
    -DVCPKG_HOST_TRIPLET="$triplet" \
    -DVCPKG_OVERLAY_TRIPLETS="$src/cmake/triplets" \
    -DVCPKG_INSTALLED_DIR="$installed" \
    -DVCPKG_MANIFEST_MODE=ON \
    -DOSV_ENABLE_CUDA=OFF \
    -DOSV_ENABLE_OPENCL=ON \
    -DOSV_BUILD_TOOLS=OFF \
    -DOSV_BUILD_TESTS=OFF \
    -DOSV_BUILD_OFX=OFF \
    -DOSV_BUILD_PREMIERE=OFF \
    -DOSV_BUILD_GUI=OFF
cmake --build "$bld" --parallel

cmake -S "$src/python" -B "$src/build/osvpy-linux" -G Ninja \
    -DCMAKE_BUILD_TYPE=Release \
    -DOSV_BUILD="$bld" \
    -DOSV_VCPKG="$installed/$triplet"
cmake --build "$src/build/osvpy-linux" --parallel

mkdir -p "$out"
built="$src/build/osvpy-linux/libosvpy.so"
cp -f "$built" "$out/"
for lib in "$installed/$triplet"/lib/lib{avcodec,avformat,avutil,swresample,swscale,OpenCL}.so.*; do
    [[ "$lib" =~ \.so\.[0-9]+$ ]] && cp -fL "$lib" "$out/"
done
echo "Built and staged: $out/libosvpy.so"
