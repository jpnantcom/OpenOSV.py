cmake_minimum_required(VERSION 3.28)
project(osvpy LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

set(OSV_ROOT "${CMAKE_CURRENT_SOURCE_DIR}/..")
if(WIN32)
    set(_osv_build_default "${OSV_ROOT}/build/vs18-opencl")
    set(_osv_vcpkg_default "${OSV_ROOT}/vcpkg_installed/x64-windows")
else()
    set(_osv_build_default "${OSV_ROOT}/build/linux-opencl")
    set(_osv_vcpkg_default "${OSV_ROOT}/vcpkg_installed/x64-linux-openosv")
endif()
set(OSV_BUILD "${_osv_build_default}" CACHE PATH "OpenOSV build tree")
set(OSV_VCPKG "${_osv_vcpkg_default}" CACHE PATH "vcpkg installed triplet tree")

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

set(OSVPY_OSV_LIBS
    osv_render
    osv_render_opencl
    osv_render_cpu
    osv_video
    osv_geom
    osv_color
    osv_meta
    osv_container
    osv_core
)
set(OSVPY_DEP_LIBS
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

if(WIN32)
    target_link_libraries(osvpy PRIVATE ${OSVPY_OSV_LIBS} ${OSVPY_DEP_LIBS})
else()
    string(REPLACE ";" "," _osv_group "${OSVPY_OSV_LIBS}")
    target_link_libraries(osvpy PRIVATE "$<LINK_GROUP:RESCAN,${_osv_group}>" ${OSVPY_DEP_LIBS} ${CMAKE_DL_LIBS})
    set_target_properties(osvpy PROPERTIES
        CXX_VISIBILITY_PRESET hidden
        VISIBILITY_INLINES_HIDDEN ON
        BUILD_WITH_INSTALL_RPATH ON
        INSTALL_RPATH "$ORIGIN"
    )
    target_link_options(osvpy PRIVATE -Wl,--exclude-libs,ALL -Wl,--no-undefined)
endif()
