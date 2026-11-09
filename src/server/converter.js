import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as media from './media.js';
import * as mlDefault from './ml.js';
import { analyzeAsync } from '../analysis/analyze.js';

export const MODES = ['fast', 'sensitive', 'quality'];
const QUALITY_LIMITS = [
  '고품질 모드: Demucs(htdemucs) 4-stem 분리 후 stem 별로 분석합니다. 분리는 완벽하지 않아 보컬↔반주 누출이 있을 수 있고, 악기별 완전 분리를 보장하지 않습니다.',
  '보컬/반주 멜로디는 Basic Pitch 노트에서 스텝마다 가장 신뢰도 높은 음 하나를 고른 것입니다(다성 음악에서는 선율이 아닐 수 있음). 빠른 짧은 음(16분음표급)에는 약합니다.',
];

/**
 * Converter 인터페이스 (나중에 원격 변환 서버로 교체 가능한 경계):
 *   meta(videoId)                                   -> { title, duration } | null
 *   fromUrl({videoId,start,end,mode,onStep,stemDir})-> AnalysisResult
 *   fromFile({bytes,start,end,mode,onStep,stemDir}) -> AnalysisResult
 *   fileDuration(bytes)                             -> number
 *   capabilities()                                  -> { quality: {ok, reason, tracker} }
 * AnalysisResult = { isMusic, reason?, code?, metrics?, limits[], analysis?, tracks?, pcm, mode,
 *                    provenance?, stems?: {name: {sha256, bytes}} }   (quality 모드는 stemDir 에 stem wav 를 남긴다)
 * 노트 중간 표현({start,end,midi,amp})과 stem wav 를 주고받는 경계라 원격 서버로 옮기기 쉽다.
 */
export function createLocalConverter({ m = media, ml = mlDefault, analyzeFn = analyzeAsync, maxSeconds = 30, device = process.env.DEMUCS_DEVICE || 'cpu' } = {}) {
  const withTmp = async (fn) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'riffweave-'));
    try { return await fn(dir); } finally { await fs.rm(dir, { recursive: true, force: true }); }
  };

  async function run(file, dir, { start, end, mode = 'fast', onStep, stemDir }) {
    onStep?.('decode');
    const pcm = await m.decodePcm(file, { start, end, maxSeconds });
    if (mode !== 'quality') return { ...(await analyzeFn(pcm, onStep, 22050, { mode })), pcm, mode };

    // ── 고품질: (1) mix 로 음악 판별 → (2) 원본 44.1k 스테레오를 Demucs 로 분리 → (3) stem 별 분석 ──
    const gate = await analyzeFn(pcm, null, 22050, { mode: 'fast' }); // 비음악이면 비싼 분리를 하지 않는다
    if (!gate.isMusic) return { ...gate, pcm, mode };
    const cap = await ml.mlCapabilities();
    if (!cap.demucs.ok) throw new media.HelperError('quality_unavailable', cap.demucs.reason);
    if (!stemDir) throw new media.HelperError('quality_unavailable', 'stem 저장 위치 없음');

    onStep?.('separate');
    const in44 = await m.decodeStereo44k(file, { start, end, maxSeconds }, path.join(dir, 'in44.wav'));
    await fs.mkdir(stemDir, { recursive: true });
    const demucs = await ml.separateStems(in44, stemDir, device);
    const stems = {};
    for (const n of ml.STEMS) { const f = path.join(stemDir, `${n}.wav`); stems[n] = { sha256: await ml.sha256File(f), bytes: (await fs.stat(f)).size }; }
    const pcmStem = {};
    for (const n of ml.STEMS) pcmStem[n] = await ml.stemToPcm22(path.join(stemDir, `${n}.wav`)); // 피치 추적 직전에 mono 22.05k 로

    onStep?.('notes');
    let bp = null, bpInfo = null;
    if (cap.basicPitch.ok) {
      const out = await ml.basicPitchNotes(['vocals', 'other'].map((n) => path.join(stemDir, `${n}.wav`)), path.join(dir, 'bp'));
      bp = { vocals: out.vocals.notes, other: out.other.notes };
      bpInfo = { model: out.vocals.model, model_sha256: out.vocals.model_sha256, model_license: out.vocals.model_license, versions: out.vocals.versions, diag: { vocals: out.vocals.diag, other: out.other.diag } };
    }
    const r = await analyzeFn(pcmStem.drums, onStep, 22050, { mode: 'quality', stems: { bass: pcmStem.bass, vocals: pcmStem.vocals, other: pcmStem.other }, bp, skipGate: true });
    if (!r.isMusic) return { ...r, pcm, mode };
    return {
      ...r, pcm, mode: 'quality', limits: [...QUALITY_LIMITS, ...r.limits.filter((l) => !l.startsWith('원곡을 그대로') && !l.startsWith('화음'))],
      metrics: { ...gate.metrics, ...r.metrics }, stems, provenance: { demucs, basicPitch: bpInfo, tracker: bp ? 'basic-pitch' : 'dsp-v2', device },
    };
  }

  return {
    meta: (videoId) => m.ytMeta(videoId),
    capabilities: async () => { const c = await ml.mlCapabilities(); return { quality: { ok: c.demucs.ok, reason: c.demucs.reason, tracker: c.basicPitch.ok ? 'basic-pitch' : 'dsp-v2', basicPitch: c.basicPitch }, device }; },
    fromUrl: ({ videoId, start, end, mode, onStep, stemDir }) => withTmp(async (dir) => {
      onStep?.('download');
      const file = await m.ytDownloadAudio(videoId, dir);
      return run(file, dir, { start, end, mode, onStep, stemDir });
    }),
    fromFile: ({ bytes, start, end, mode, onStep, stemDir }) => withTmp(async (dir) => {
      const file = path.join(dir, 'upload.bin');
      await fs.writeFile(file, bytes);
      return run(file, dir, { start, end, mode, onStep, stemDir });
    }),
    fileDuration: (bytes) => withTmp(async (dir) => {
      const file = path.join(dir, 'upload.bin');
      await fs.writeFile(file, bytes);
      return m.probeDuration(file);
    }),
  };
}
