"""Basic Pitch (ONNX, TensorFlow 없이) 노트 추출. 입력 wav 여러 개 -> 각각 JSON(노트 이벤트 중간 표현).
사용: python basicpitch.py out_dir in1.wav [in2.wav ...]
출력 JSON: {model, versions, notes:[{start,end,midi,amp}]}  (start/end 초, amp 0~1 신뢰도 대용). 서버 교체 시 이 표현만 맞추면 된다."""
import json, os, sys, time
import warnings; warnings.filterwarnings("ignore")
import logging; logging.disable(logging.WARNING)
from basic_pitch import ICASSP_2022_MODEL_PATH
from basic_pitch.inference import Model, predict
import basic_pitch, onnxruntime
import soundfile as sf, hashlib
MODEL_SHA = hashlib.sha256(open(ICASSP_2022_MODEL_PATH, 'rb').read()).hexdigest()

def main():
    out_dir, files = sys.argv[1], sys.argv[2:]
    os.makedirs(out_dir, exist_ok=True)
    model = Model(ICASSP_2022_MODEL_PATH)  # 한 번만 로드
    for f in files:
        t = time.time()
        _, _, events = predict(f, model)
        notes = [{"start": round(float(s), 4), "end": round(float(e), 4), "midi": int(p), "amp": round(float(a), 4)} for s, e, p, a, *_ in events]
        notes.sort(key=lambda n: n["start"])
        info = sf.info(f)                                   # 진단: 입력 길이/샘플레이트와 노트가 덮는 시간 범위를 함께 기록
        dur = info.frames / info.samplerate
        diag = {"input_seconds": round(dur, 3), "input_sr": info.samplerate, "input_channels": info.channels,
                "model_sr": 22050, "model_window_seconds": 2.0, "approx_windows": int(dur // 1.8) + 1,
                "first_note_start": notes[0]["start"] if notes else None, "last_note_end": notes[-1]["end"] if notes else None,
                "note_time_within_input": bool(not notes or notes[-1]["end"] <= dur + 0.05)}
        base = os.path.splitext(os.path.basename(f))[0]
        with open(os.path.join(out_dir, base + ".json"), "w") as fh:
            json.dump({"model": "basic-pitch icassp_2022 (nmp.onnx)", "model_sha256": MODEL_SHA, "model_license": "Apache-2.0 (spotify/basic-pitch)", "versions": {"basic_pitch": getattr(basic_pitch, "__version__", "0.4.0"), "onnxruntime": onnxruntime.__version__},
                       "seconds": round(time.time() - t, 2), "diag": diag, "notes": notes}, fh)
        print(base, len(notes), "notes", round(time.time() - t, 2), "s", json.dumps(diag), flush=True)

main()
