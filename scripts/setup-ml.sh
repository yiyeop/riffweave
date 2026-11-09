#!/bin/bash
# 고품질 모드용 ML 환경(arm64 네이티브) — 시스템 Python 은 건드리지 않고 .tools/venv-ml 에만 설치한다.
# /usr/local/bin/python3.* 는 전부 x86_64(Rosetta)라 사용하지 않는다. /opt/homebrew/bin/python3.12 = arm64.
set -u
cd "$(dirname "$0")/.."
LOG=.tools/ml-setup.log; mkdir -p .tools; : > "$LOG"
PY=${ML_PYTHON:-/opt/homebrew/bin/python3.12}
step() { echo "[$(date +%H:%M:%S)] $*" | tee -a "$LOG"; }
step "python: $($PY -c 'import sys,platform;print(sys.version.split()[0], platform.machine())')"
[ -d .tools/venv-ml ] || $PY -m venv .tools/venv-ml >>"$LOG" 2>&1 || { step "FAIL venv"; exit 1; }
P=.tools/venv-ml/bin/python
step "pip upgrade"; $P -m pip install -q -U pip >>"$LOG" 2>&1
step "install torch/torchaudio (arm64 wheel)"; $P -m pip install -q torch torchaudio >>"$LOG" 2>&1 && step "OK torch" || { step "FAIL torch (see log)"; exit 2; }
step "install demucs+soundfile"; $P -m pip install -q demucs soundfile >>"$LOG" 2>&1 && step "OK demucs" || step "FAIL demucs (see log)"
step "install basic-pitch"; $P -m pip install -q basic-pitch >>"$LOG" 2>&1 && step "OK basic-pitch" || step "FAIL basic-pitch (see log)"
step "smoke"; $P - >>"$LOG" 2>&1 <<'PY' && step "SMOKE_OK" || step "SMOKE_FAIL"
import platform, torch
print("machine", platform.machine(), "torch", torch.__version__, "mps", torch.backends.mps.is_available())
PY
tail -3 "$LOG"
