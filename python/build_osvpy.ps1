$ErrorActionPreference = 'Stop'

$tmp = 'D:\Programs\vcpkg_cache\tmp'
New-Item -ItemType Directory -Force -Path $tmp | Out-Null
$env:TEMP = $tmp
$env:TMP = $tmp
$env:PATH = "D:\Programs\cmake\bin;D:\Programs\ninja;$env:PATH"

$vcvars = 'C:\Program Files\Microsoft Visual Studio\18\Professional\VC\Auxiliary\Build\vcvars64.bat'
$src = 'D:\Dev\NC\OpenOSV\python'
$bld = 'D:\Dev\NC\OpenOSV\build\osvpy'
$osvBin = 'D:\Dev\NC\OpenOSV\build\vs18-opencl\bin'

$cmd = @(
    "call `"$vcvars`" >nul"
    "cmake -S `"$src`" -B `"$bld`" -G Ninja -DCMAKE_MAKE_PROGRAM=D:/Programs/ninja/ninja.exe -DCMAKE_BUILD_TYPE=Release -DCMAKE_CXX_COMPILER=cl -DCMAKE_MSVC_DEBUG_INFORMATION_FORMAT=Embedded"
    "cmake --build `"$bld`" --parallel"
) -join ' && '

cmd /c $cmd
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

# Copy osvpy.dll next to the already-copied runtime DLLs for clean single-folder loading
Copy-Item -Force "$bld\osvpy.dll" "$osvBin\osvpy.dll"
Write-Host "Built and staged: $osvBin\osvpy.dll" -ForegroundColor Green
