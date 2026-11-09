// 직접 합성한 짧은 데모 오디오(저작권 문제 없음). 110BPM 4/4 8마디, 킥/스네어/하이햇 + 베이스 + 리드.
// 실행: node scripts/make-demo.js  -> public/samples/demo.wav (22050Hz mono 16bit)
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { toWav } from '../src/server/wav.js';

export const DEMO = {
  bpm: 110, bars: 8,
  kick: [0, 7, 10], snare: [4, 12], hat: [0, 2, 4, 6, 8, 10, 12, 14],
  bass: [33, 33, 36, 31], // 마디별 A1, A1, C2, G1 (4스텝 단위가 아니라 마디당 한 음, 4분음표 4번 반복)
  lead: [[60, 64, 67, 64], [69, 67, 64, 62]], // 마디별 (홀짝) 2스텝 단위 음
};
const SR = 22050;
const hz = (m) => 440 * 2 ** ((m - 69) / 12);

export function renderDemo() {
  const step = 60 / DEMO.bpm / 4, total = Math.round(step * 16 * DEMO.bars * SR);
  const x = new Float32Array(total);
  let seed = 12345; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32) * 2 - 1;
  const at = (j) => Math.round(j * step * SR);
  for (let bar = 0; bar < DEMO.bars; bar++) for (let s = 0; s < 16; s++) {
    const j = bar * 16 + s, i0 = at(j);
    if (DEMO.kick.includes(s)) for (let i = 0; i < 0.18 * SR && i0 + i < total; i++) { const t = i / SR; x[i0 + i] += 0.8 * Math.sin(2 * Math.PI * (50 * t + 90 * (1 - Math.exp(-30 * t)) / 30)) * Math.exp(-14 * t); }
    if (DEMO.snare.includes(s)) for (let i = 0; i < 0.15 * SR && i0 + i < total; i++) { const t = i / SR; x[i0 + i] += 0.45 * rnd() * Math.exp(-22 * t) + 0.2 * Math.sin(2 * Math.PI * 190 * t) * Math.exp(-25 * t); }
    if (DEMO.hat.includes(s)) { let p = 0; for (let i = 0; i < 0.04 * SR && i0 + i < total; i++) { const t = i / SR, n = rnd(); x[i0 + i] += 0.18 * (n - p) * Math.exp(-90 * t); p = n; } }
    if (s % 4 === 0) { const f = hz(DEMO.bass[bar % DEMO.bass.length]); for (let i = 0; i < step * 3.6 * SR && i0 + i < total; i++) { const t = i / SR; x[i0 + i] += 0.35 * Math.sin(2 * Math.PI * f * t) * Math.min(1, t * 80) * Math.exp(-1.5 * t); } }
    if (s % 2 === 0) { const m = DEMO.lead[bar % 2][(s / 2) % 4]; const f = hz(m); for (let i = 0; i < step * 1.9 * SR && i0 + i < total; i++) { const t = i / SR, ph = (f * t) % 1; x[i0 + i] += 0.22 * (4 * Math.abs(ph - 0.5) - 1) * Math.min(1, t * 150) * Math.exp(-2 * t); } }
  }
  let mx = 0; for (const v of x) mx = Math.max(mx, Math.abs(v)); for (let i = 0; i < total; i++) x[i] = (x[i] / mx) * 0.8;
  return x;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public/samples/demo.wav');
  fs.writeFileSync(out, toWav(renderDemo()));
  console.log('wrote', out);
}
