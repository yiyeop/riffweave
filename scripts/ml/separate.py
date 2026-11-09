"""Demucs htdemucs 4-stem 분리 러너 (safetensors 경로만 사용 — torch.load/pickle 경로는 쓰지 않음).
사용: python separate.py <in.wav(44.1k stereo)> <out_dir> [device=cpu|mps]
출력: out_dir/{vocals,drums,bass,other}.wav (44.1kHz 스테레오 16bit) + provenance.json (모델/가중치 해시/버전/소요 시간).
정확한 분리를 보장하지 않는다: 보컬↔반주 누출 가능."""
import hashlib, json, os, sys, time
import warnings; warnings.filterwarnings("ignore")

def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()

def main():
    src, out, dev = sys.argv[1], sys.argv[2], (sys.argv[3] if len(sys.argv) > 3 else "cpu")
    os.makedirs(out, exist_ok=True)
    import numpy as np, soundfile as sf, torch, demucs
    from demucs.hf import get_hf_model          # safetensors 로드(HF hub). pickle(.th) 경로 미사용
    from demucs.apply import apply_model
    from huggingface_hub import hf_hub_download
    t0 = time.time()
    model = get_hf_model("htdemucs"); model.eval()
    wav, sr = sf.read(src, always_2d=True, dtype="float32")        # (n, ch)
    if sr != model.samplerate:
        raise SystemExit(f"입력 샘플레이트 {sr} != {model.samplerate}")
    x = torch.from_numpy(wav.T.copy())                                # (ch, n)
    if x.shape[0] == 1: x = x.repeat(2, 1)
    ref = x.mean(0); x = (x - ref.mean()) / (ref.std() + 1e-8)       # demucs.separate 와 동일한 정규화
    with torch.no_grad():
        y = apply_model(model, x[None], device=dev, split=True, overlap=0.25, progress=False)[0]
    y = y * (ref.std() + 1e-8) + ref.mean()
    for name, st in zip(model.sources, y):
        a = st.cpu().numpy().T
        a = np.clip(a, -1, 1)
        sf.write(os.path.join(out, f"{name}.wav"), a, model.samplerate, subtype="PCM_16")
    repo = "adefossez/HTDemucs"
    w = hf_hub_download(repo, "955717e8.safetensors")
    prov = {
        "model": "htdemucs", "repo": repo, "weights_file": os.path.basename(w), "weights_format": "safetensors",
        "weights_sha256": sha256(w), "weights_bytes": os.path.getsize(w), "sources": list(model.sources),
        "versions": {"demucs": demucs.__version__, "torch": torch.__version__},
        "device": dev, "seconds": round(time.time() - t0, 2),
        "license": {"demucs_code": "MIT (facebookresearch/demucs)", "weights": "HF 모델 카드 라이선스 미확인 — 상업 이용 전 확인 필요"},
        "limits": "보컬/반주 누출 가능, 악기별 완전 분리 아님",
    }
    with open(os.path.join(out, "provenance.json"), "w") as f: json.dump(prov, f, indent=1)
    print("OK", prov["seconds"], "s", dev)

main()
