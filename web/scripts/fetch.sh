#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
shopt -s nullglob
REPO=https://github.com/jpnantcom/OpenOSV.py
COMMIT=73d1785bbd55662947092218ec9e8932ea7aa22b
if [ ! -d .openosv/.git ]; then
  git init -q .openosv
  git -C .openosv remote add origin "$REPO"
  git -C .openosv config remote.origin.promisor true
  git -C .openosv config remote.origin.partialclonefilter blob:none
  git -C .openosv sparse-checkout set --no-cone /include /src /LICENSE /NOTICE
fi
git -C .openosv cat-file -e "$COMMIT^{commit}" 2>/dev/null || git -C .openosv fetch -q --depth 1 --filter=blob:none origin "$COMMIT"
git -C .openosv checkout -qf "$COMMIT"
git -C .openosv clean -fdq
for p in patches/*.patch; do git -C .openosv apply --whitespace=nowarn "../$p"; done
