#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
SRC=$1; OUT=$2; N=${3:-249}
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
g++ -O3 -march=native -fopenmp -ffast-math scene.cpp -o "$T/scene"
node motion.mjs "$SRC" "$T/motion.bin" "$N"
for l in 0 1; do
  OMP_NUM_THREADS=10 "$T/scene" "$T/motion.bin" "$N" $l | ffmpeg -v error -f rawvideo -pix_fmt yuv420p10le -s 3840x3840 -r 50 -i - \
    -c:v libx265 -preset ultrafast -x265-params "log-level=error:keyint=60:min-keyint=60:scenecut=0:bframes=0:colorprim=bt709:transfer=bt709:colormatrix=bt709:range=limited" \
    -b:v 40M -tag:v hvc1 "$T/lens$l.mp4" &
done
wait
python3 mux.py "$SRC" "$T/lens0.mp4" "$T/lens1.mp4" "$OUT" "$N" ${4:-}
ls -l "$OUT"
