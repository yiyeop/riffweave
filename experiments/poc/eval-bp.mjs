// 합성 정답 시나리오(seed 3)에서 baseline DSP / DSP V2 / Basic Pitch(ONNX) 의 리드 추출 비교.
// Basic Pitch 는 다성 노트 이벤트를 내므로 "스텝 중심 시각에 울리는 노트 중 amp 최대"를 선율로 고른다(선택 규칙에 따라 결과가 달라질 수 있음).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { leadTrack, leadTrackV2 } from '../../src/analysis/analyze.js';
import { score } from '../../test/helpers/synth.js';
const SR = 22050, dir = 'experiments/poc';
const idx = JSON.parse(fs.readFileSync(`${dir}/synth/index.json`, 'utf8'));
const rms = (p) => Math.sqrt(p.reduce((a, v) => a + v * v, 0) / p.length);
const pcmOf = (f) => { const b = execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-ac', '1', '-ar', String(SR), '-f', 'f32le', 'pipe:1'], { maxBuffer: 1 << 28 }); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); };
const bpMelody = (notes, centers) => centers.map((c) => { const t = c / SR; let best = null; for (const n of notes) if (n.start <= t && t < n.end && (!best || n.amp > best.amp)) best = n; return best ? best.midi : null; });
const fmt = (s) => `R${(s.recall * 100).toFixed(0).padStart(3)} P${isNaN(s.precision) ? ' – ' : (s.precision * 100).toFixed(0).padStart(3)} oct${(s.octErrRate * 100).toFixed(0).padStart(3)}`;
const sums = { baseline: [0, 0, 0], v2: [0, 0, 0], bp: [0, 0, 0] };
console.log('scenario'.padEnd(34), 'baseline DSP'.padEnd(20), 'DSP V2'.padEnd(20), 'Basic Pitch(ONNX)');
for (const name of idx) {
  const { name: sn, truth, centers } = JSON.parse(fs.readFileSync(`${dir}/synth/${name}.json`, 'utf8'));
  const pcm = pcmOf(`${dir}/synth/${name}.wav`);
  const bp = JSON.parse(fs.readFileSync(`${dir}/bp-synth/${name}.json`, 'utf8')).notes;
  const s = {
    baseline: score(leadTrack(pcm, SR, centers, 4.0, rms(pcm) * 0.15), truth),
    v2: score(leadTrackV2(pcm, SR, centers).notes, truth),
    bp: score(bpMelody(bp, centers), truth),
  };
  console.log(sn.padEnd(34), fmt(s.baseline).padEnd(20), fmt(s.v2).padEnd(20), fmt(s.bp));
  for (const k of Object.keys(sums)) { sums[k][0] += s[k].recall; sums[k][1] += isNaN(s[k].precision) ? 0 : s[k].precision; sums[k][2] += s[k].octErrRate; }
}
const n = idx.length, m = (k) => `R${(sums[k][0] / n * 100).toFixed(0).padStart(3)} P${(sums[k][1] / n * 100).toFixed(0).padStart(3)} oct${(sums[k][2] / n * 100).toFixed(0).padStart(3)}`;
console.log('MEAN'.padEnd(34), m('baseline').padEnd(20), m('v2').padEnd(20), m('bp'));
