import { promises as fs, existsSync } from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run, HelperError, FFMPEG } from './media.js';

// 고품질 모드(ML) 연동: 격리된 arm64 venv(.tools/venv-ml)의 Python 러너를 셸 없이 argv 로 호출한다.
// 모델 가중치/stem/중간 산출물은 data/ 또는 .tools/ 에만 두며(gitignore), 소스에는 러너 스크립트만 둔다.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const ML_PY = process.env.ML_PYTHON || path.join(ROOT, '.tools/venv-ml/bin/python');
const SEP = path.join(ROOT, 'scripts/ml/separate.py'), BPY = path.join(ROOT, 'scripts/ml/basicpitch.py');
export const ML_LIMITS = { separateTimeoutMs: 300_000, notesTimeoutMs: 90_000, probeTimeoutMs: 40_000 };
export const STEMS = ['vocals', 'drums', 'bass', 'other'];

export const sha256File = async (f) => crypto.createHash('sha256').update(await fs.readFile(f)).digest('hex');
export const sha256Buf = (b) => crypto.createHash('sha256').update(b).digest('hex');

let capCache = null;
/** 고품질 모드 사용 가능 여부 (실제로 import 되는지 확인; 결과 캐시). 실패 시 이유 문자열 제공 → 화면 버튼 비활성 + 빠른 모드 안내 */
export async function mlCapabilities(force = false) {
  if (capCache && !force) return capCache;
  const cap = { demucs: { ok: false, reason: '' }, basicPitch: { ok: false, reason: '' }, device: process.env.DEMUCS_DEVICE || 'cpu' };
  if (!existsSync(ML_PY)) { cap.demucs.reason = cap.basicPitch.reason = 'ML venv 없음 — scripts/setup-ml.sh 실행 필요 (arm64 Python 3.12)'; return (capCache = cap); }
  const probe = async (code) => { try { await run(ML_PY, ['-c', code], { timeout: ML_LIMITS.probeTimeoutMs }); return ''; } catch (e) { return String(e.detail || e.message).split('\n').filter(Boolean).pop()?.slice(0, 160) || '실행 실패'; } };
  cap.demucs.reason = await probe('import platform,demucs,torch,soundfile,safetensors;assert platform.machine()=="arm64","not arm64"'); cap.demucs.ok = !cap.demucs.reason;
  cap.basicPitch.reason = await probe('import basic_pitch,onnxruntime;from basic_pitch import ICASSP_2022_MODEL_PATH'); cap.basicPitch.ok = !cap.basicPitch.reason;
  return (capCache = cap);
}

/** Demucs 4-stem 분리. input: 44.1kHz 스테레오 wav. 결과 outDir/{vocals,drums,bass,other}.wav + provenance.json */
export async function separateStems(inputWav, outDir, device = 'cpu') {
  await run(ML_PY, [SEP, inputWav, outDir, device], { timeout: ML_LIMITS.separateTimeoutMs, maxBuffer: 1 << 22 })
    .catch((e) => { throw e instanceof HelperError && e.code === 'helper_timeout' ? e : new HelperError('separation_failed', String(e.detail || e.message).slice(-300)); });
  return JSON.parse(await fs.readFile(path.join(outDir, 'provenance.json'), 'utf8'));
}

/** Basic Pitch(ONNX) 노트 이벤트 추출 — wav 여러 개를 한 번에 (모델 1회 로드). 반환: { name: {notes, diag, versions} } */
export async function basicPitchNotes(wavs, outDir) {
  await run(ML_PY, [BPY, outDir, ...wavs], { timeout: ML_LIMITS.notesTimeoutMs, maxBuffer: 1 << 22 })
    .catch((e) => { throw e instanceof HelperError && e.code === 'helper_timeout' ? e : new HelperError('notes_failed', String(e.detail || e.message).slice(-300)); });
  const out = {};
  for (const w of wavs) { const n = path.basename(w, '.wav'); out[n] = JSON.parse(await fs.readFile(path.join(outDir, `${n}.json`), 'utf8')); }
  return out;
}

/** stem(44.1k 스테레오)을 피치 추적 직전에 mono 22.05kHz float32 로 변환 */
export async function stemToPcm22(wav) {
  const buf = await run(FFMPEG, ['-v', 'error', '-i', wav, '-vn', '-ac', '1', '-ar', '22050', '-f', 'f32le', 'pipe:1'], { timeout: 60_000, maxBuffer: 22050 * 4 * 130, encoding: 'buffer' });
  return Float32Array.from(new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 4)));
}
