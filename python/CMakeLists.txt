cmake_minimum_required(VERSION 3.28)
project(osvpy LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

set(OSV_ROOT "${CMAKE_CURRENT_SOURCE_DIR}/..")
set(OSV_BUILD "${OSV_ROOT}/build/vs18-opencl")
set(OSV_VCPKG "${OSV_ROOT}/vcpkg_installed/x64-windows")

add_library(osvpy SHARED
    osvpy.cpp
    osvpy.h
)

target_compile_definitions(osvpy PRIVATE
    OSVPY_EXPORTS=1
    OSV_HAVE_OPENCL=1
    NOMINMAX
    WIN32_LEAN_AND_MEAN
    _CRT_SECURE_NO_WARNINGS
)

if(MSVC)
    target_compile_options(osvpy PRIVATE /utf-8 /EHsc /O2 /MD)
endif()

target_include_directories(osvpy PRIVATE
    "${CMAKE_CURRENT_SOURCE_DIR}"
    "${OSV_ROOT}/include"
    "${OSV_BUILD}/generated"
    "${OSV_VCPKG}/include"
)

target_link_directories(osvpy PRIVATE
    "${OSV_BUILD}/lib"
    "${OSV_VCPKG}/lib"
)

target_link_libraries(osvpy PRIVATE
    osv_render
    osv_render_opencl
    osv_render_cpu
    osv_video
    osv_geom
    osv_color
    osv_meta
    osv_container
    osv_core
    avcodec
    avformat
    avutil
    swresample
    OpenCL
    spdlog
    fmt
    miniz
    z
)
