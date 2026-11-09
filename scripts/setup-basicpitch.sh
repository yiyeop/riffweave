#!/bin/bash
# Basic Pitch 를 TensorFlow 없이(ONNX 런타임) 설치: 전체 의존성 해결이 'resolution-too-deep' 으로 실패해 --no-deps + 최소 런타임 의존성으로 구성
cd "$(dirname "$0")/.."
LOG=.tools/ml-setup-bp.log; : > "$LOG"; P=.tools/venv-ml/bin/python
step() { echo "[$(date +%H:%M:%S)] $*" | tee -a "$LOG"; }
step "install basic-pitch --no-deps"; $P -m pip install -q --no-deps basic-pitch >>"$LOG" 2>&1 && step "OK bp" || { step "FAIL bp"; exit 1; }
step "install runtime deps (onnxruntime, numpy, scipy, librosa, resampy, pretty_midi, mir_eval)"
$P -m pip install -q onnxruntime numpy scipy librosa resampy pretty_midi mir_eval typing_extensions >>"$LOG" 2>&1 && step "OK deps" || { step "FAIL deps"; exit 2; }
step "smoke"; $P - >>"$LOG" 2>&1 <<'PY' && step "SMOKE_OK" || step "SMOKE_FAIL"
import basic_pitch, importlib
from basic_pitch import ICASSP_2022_MODEL_PATH
print("model path", ICASSP_2022_MODEL_PATH)
from basic_pitch.inference import Model
print("Model class ok")
PY
tail -4 "$LOG"
