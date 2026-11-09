// 8비트 전처리 가설 실험: 분석 입력 PCM 을 8비트로 양자화(비트크러시)한 뒤 같은 추적기를 돌려 검출 지표가 개선되는지 비교한다.
// 정보 손실 우려만으로 기각하지 않고 실제 측정. (합성 정답은 seed 3 한 세트 — 독립 평가 아님, 방향 확인용)
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { leadTrack, leadTrackV2 } from '../../src/analysis/analyze.js';
import { SCENARIOS, build } from '../../scripts/bench-lead.mjs';
import { score, SR } from '../../test/helpers/synth.js';
const rms = (p) => Math.sqrt(p.reduce((a, v) => a + v * v, 0) / p.length);
const crush = (pcm, bits) => { const q = 2 ** (bits - 1); return Float32Array.from(pcm, (v) => Math.round(v * q) / q); }; // 진폭 양자화 (샘플레이트 유지)
const impls = { baseline: (p, c) => leadTrack(p, SR, c, 4.0, rms(p) * 0.15), 'V2': (p, c) => leadTrackV2(p, SR, c).notes };
const variants = { original: (p) => p, '8bit': (p) => crush(p, 8), '4bit(참고)': (p) => crush(p, 4) };
console.log('합성(seed3, 11 시나리오 평균) recall/precision');
for (const [vn, vf] of Object.entries(variants)) {
  const row = [];
  for (const [iname, fn] of Object.entries(impls)) {
    let r = 0, pr = 0;
    for (const sc of SCENARIOS) { const { pcm, centers, truth } = build(sc, 3); const s = score(fn(vf(pcm), centers), truth); r += s.recall; pr += isNaN(s.precision) ? 0 : s.precision; }
    row.push(`${iname}: R ${(r / SCENARIOS.length * 100).toFixed(0)} P ${(pr / SCENARIOS.length * 100).toFixed(0)}`);
  }
  console.log(vn.padEnd(12), row.join('   '));
}
// ETA 0~30 분석 입력 PCM: 정답 없음 → 검출률/옥타브 분포만
const b = execFileSync('ffmpeg', ['-v', 'error', '-i', 'experiments/baseline/eta_0_30_analysis_pcm.wav', '-ac', '1', '-ar', '22050', '-f', 'f32le', 'pipe:1'], { maxBuffer: 1 << 28 });
const eta = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
const steps = 256, stepSec = 60 / 135 / 4, centers = Array.from({ length: steps }, (_, j) => (0.5 + (j + 0.5) * stepSec) * SR);
console.log('\nETA 0~30 (정답 없음: 검출률/옥타브 분포만)');
for (const [vn, vf] of Object.entries(variants)) for (const [iname, fn] of Object.entries(impls)) {
  const n = fn(vf(eta), centers); const v = n.filter((x) => x != null), oc = {}; v.forEach((m) => { const k = Math.floor(m / 12) - 1; oc[k] = (oc[k] || 0) + 1; });
  console.log(vn.padEnd(12), iname.padEnd(9), 'voiced', (v.length / n.length * 100).toFixed(0) + '%', 'octaves', JSON.stringify(oc));
}
