#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
OSV=$1; SRC=$2; OUT=$3; N=${4:-125}
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
ffmpeg -v error -i "$OSV" -filter_complex "[0:v:0]select='not(mod(n,2))',scale=1024:1024:flags=area[a];[0:v:1]select='not(mod(n,2))',scale=1024:1024:flags=area[b];[a][b]hstack,format=yuv420p,setpts=N/25/TB[v]" \
  -map "[v]" -r 25 -frames:v "$N" -c:v libx264 -preset fast -bf 0 -g 30 -b:v 8M -colorspace bt709 -color_primaries bt709 -color_trc bt709 -color_range tv "$T/v.mp4"
FPS=25 python3 mux.py "$SRC" "$T/v.mp4" - "$OUT" "$N"
ls -l "$OUT"
