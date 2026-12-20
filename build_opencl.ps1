# Build OpenOSV (OpenCL + CPU, Release) using VS 2026 (v18) and staged D:\ tools
# Keeps all vcpkg downloads, binary cache, and temp files off C:\.
$ErrorActionPreference = 'Stop'

$tmp = 'D:\Programs\vcpkg_cache\tmp'
New-Item -ItemType Directory -Force -Path $tmp | Out-Null

# Clean partial tool extractions left by interrupted runs
Get-ChildItem 'D:\Programs\vcpkg_cache\downloads\tools' -Directory -Filter '*.partial*' -ErrorAction SilentlyContinue |
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue

$env:TEMP = $tmp
$env:TMP = $tmp
$env:VCPKG_ROOT = 'D:\Programs\vcpkg'
$env:VCPKG_DOWNLOADS = 'D:\Programs\vcpkg_cache\downloads'
$env:VCPKG_DEFAULT_BINARY_CACHE = 'D:\Programs\vcpkg_cache\bincache'
$env:VCPKG_DISABLE_METRICS = '1'
$env:PATH = "D:\Programs\cmake\bin;D:\Programs\ninja;D:\Programs\vcpkg;C:\Program Files\7-Zip;$env:PATH"

$vcvars = 'C:\Program Files\Microsoft Visual Studio\18\Professional\VC\Auxiliary\Build\vcvars64.bat'
if (-not (Test-Path $vcvars)) {
    throw "vcvars64.bat not found at $vcvars"
}

$srcDir   = 'D:\Dev\NC\OpenOSV'
$buildDir = 'D:\Dev\NC\OpenOSV\build\vs18-opencl'
$vcpkgDir = 'D:\Dev\NC\OpenOSV\vcpkg_installed'

$cmd = @(
    "call `"$vcvars`""
    "cmake -S `"$srcDir`" -B `"$buildDir`" -G Ninja" +
    " -DCMAKE_MAKE_PROGRAM=D:/Programs/ninja/ninja.exe" +
    " -DCMAKE_BUILD_TYPE=Release" +
    " -DCMAKE_C_COMPILER=cl" +
    " -DCMAKE_CXX_COMPILER=cl" +
    " -DCMAKE_MSVC_DEBUG_INFORMATION_FORMAT=Embedded" +
    " -DCMAKE_TOOLCHAIN_FILE=D:/Programs/vcpkg/scripts/buildsystems/vcpkg.cmake" +
    " -DVCPKG_TARGET_TRIPLET=x64-windows" +
    " -DVCPKG_INSTALLED_DIR=`"$vcpkgDir`"" +
    " -DVCPKG_MANIFEST_MODE=ON" +
    " -DOSV_ENABLE_CUDA=OFF" +
    " -DOSV_ENABLE_OPENCL=ON" +
    " -DOSV_BUILD_TESTS=OFF" +
    " -DOSV_BUILD_OFX=OFF" +
    " -DOSV_BUILD_PREMIERE=OFF" +
    " -DOSV_BUILD_GUI=OFF"
    "cmake --build `"$buildDir`" --parallel"
) -join ' && '

Write-Host "Running OpenOSV OpenCL + CPU Release build..." -ForegroundColor Cyan
cmd /c $cmd
if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
}
Write-Host "`nBuild completed: $buildDir" -ForegroundColor Green
