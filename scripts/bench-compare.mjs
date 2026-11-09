// 리드 추적 전/후 비교(held-out seed 포함): node scripts/bench-compare.mjs
// 튜닝은 seed 3 에서만 했고, 7/19/41 은 보류(held-out) 평가. 지표: 정확 recall, precision, F1, 옥타브 오류율, 무음 오검출.
import { leadTrack, leadTrackV2 } from '../src/analysis/analyze.js';
import { SCENARIOS, build } from './bench-lead.mjs';
import { score, SR } from '../test/helpers/synth.js';
const rms = (p) => Math.sqrt(p.reduce((a, v) => a + v * v, 0) / p.length);
const impls = {
  baseline: (pcm, centers) => leadTrack(pcm, SR, centers, 4.0, rms(pcm) * 0.15),
  'V2 (현재 기본)': (pcm, centers) => leadTrackV2(pcm, SR, centers).notes,
};
const f1 = (r, p) => (r + p ? (2 * r * p) / (r + p) : 0);
const seedsets = { 'tune seed3': [3], 'held-out 7/19/41': [7, 19, 41] };
const only = process.argv[2];
for (const [setName, seeds] of Object.entries(seedsets)) {
  console.log(`\n=== ${setName} ===`);
  const perSc = {};
  for (const [iname, fn] of Object.entries(impls)) {
    for (const sc of SCENARIOS) {
      let r = 0, p = 0, oe = 0, fp = 0, n = 0, pn = 0, fn_ = 0;
      for (const seed of seeds) {
        const { pcm, centers, truth } = build(sc, seed); const s = score(fn(pcm, centers), truth);
        r += s.recall; if (!isNaN(s.precision)) { p += s.precision; pn++; } oe += s.octErrRate; if (!isNaN(s.fpRate)) { fp += s.fpRate; fn_++; } n++;
      }
      (perSc[sc.name] ??= {})[iname] = { r: r / n, p: pn ? p / pn : 0, oe: oe / n, fp: fn_ ? fp / fn_ : NaN };
    }
  }
  const names = Object.keys(impls);
  console.log('scenario'.padEnd(34) + names.map((n) => n.padEnd(34)).join(''));
  const mean = Object.fromEntries(names.map((n) => [n, { r: 0, p: 0, f: 0, oe: 0, c: 0 }]));
  for (const [sc, v] of Object.entries(perSc)) {
    console.log(sc.padEnd(34) + names.map((n) => `R ${(v[n].r * 100).toFixed(0).padStart(3)} P ${(v[n].p * 100).toFixed(0).padStart(3)} F1 ${(f1(v[n].r, v[n].p) * 100).toFixed(0).padStart(3)} oct ${(v[n].oe * 100).toFixed(0).padStart(2)}`.padEnd(34)).join(''));
    for (const n of names) { const m = mean[n]; m.r += v[n].r; m.p += v[n].p; m.f += f1(v[n].r, v[n].p); m.oe += v[n].oe; m.c++; }
  }
  console.log('MEAN'.padEnd(34) + names.map((n) => `R ${(mean[n].r / mean[n].c * 100).toFixed(0).padStart(3)} P ${(mean[n].p / mean[n].c * 100).toFixed(0).padStart(3)} F1 ${(mean[n].f / mean[n].c * 100).toFixed(0).padStart(3)} oct ${(mean[n].oe / mean[n].c * 100).toFixed(0).padStart(2)}`.padEnd(34)).join(''));
}
