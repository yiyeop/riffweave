// 융합 규칙 비교(seed 3, 튜닝 최소화 — 규칙 2개만): bpFirst = BP 우선, 빈 스텝을 V2 로 채움 / v2First = V2 우선, 빈 스텝을 BP 로 채움
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { leadTrackV2 } from '../../src/analysis/analyze.js';
import { score } from '../../test/helpers/synth.js';
const SR = 22050, dir = 'experiments/poc';
const idx = JSON.parse(fs.readFileSync(`${dir}/synth/index.json`, 'utf8'));
const pcmOf = (f) => { const b = execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-ac', '1', '-ar', String(SR), '-f', 'f32le', 'pipe:1'], { maxBuffer: 1 << 28 }); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); };
const bpMelody = (notes, centers) => centers.map((c) => { const t = c / SR; let best = null; for (const n of notes) if (n.start <= t && t < n.end && (!best || n.amp > best.amp)) best = n; return best ? best.midi : null; });
const fmt = (s) => `R${(s.recall * 100).toFixed(0).padStart(3)} P${isNaN(s.precision) ? ' – ' : (s.precision * 100).toFixed(0).padStart(3)} fp${isNaN(s.fpRate) ? ' –' : (s.fpRate * 100).toFixed(0).padStart(3)}`;
const acc = { v2: [0, 0, 0], bp: [0, 0, 0], bpFirst: [0, 0, 0], v2First: [0, 0, 0] };
console.log('scenario'.padEnd(34), 'V2'.padEnd(18), 'BP'.padEnd(18), 'BP→V2 fill'.padEnd(18), 'V2→BP fill');
for (const name of idx) {
  const { name: sn, truth, centers } = JSON.parse(fs.readFileSync(`${dir}/synth/${name}.json`, 'utf8'));
  const pcm = pcmOf(`${dir}/synth/${name}.wav`);
  const v2 = leadTrackV2(pcm, SR, centers).notes, bp = bpMelody(JSON.parse(fs.readFileSync(`${dir}/bp-synth/${name}.json`, 'utf8')).notes, centers);
  const s = { v2: score(v2, truth), bp: score(bp, truth), bpFirst: score(bp.map((m, i) => m ?? v2[i]), truth), v2First: score(v2.map((m, i) => m ?? bp[i]), truth) };
  console.log(sn.padEnd(34), fmt(s.v2).padEnd(18), fmt(s.bp).padEnd(18), fmt(s.bpFirst).padEnd(18), fmt(s.v2First));
  for (const k of Object.keys(acc)) { acc[k][0] += s[k].recall; acc[k][1] += isNaN(s[k].precision) ? 0 : s[k].precision; acc[k][2] += isNaN(s[k].fpRate) ? 0 : s[k].fpRate; }
}
const n = idx.length, m = (k) => `R${(acc[k][0] / n * 100).toFixed(0).padStart(3)} P${(acc[k][1] / n * 100).toFixed(0).padStart(3)} fp${(acc[k][2] / n * 100).toFixed(0).padStart(3)}`;
console.log('MEAN'.padEnd(34), m('v2').padEnd(18), m('bp').padEnd(18), m('bpFirst').padEnd(18), m('v2First'));
