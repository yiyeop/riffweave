// 리드(멜로디) 추적 벤치: 정답 있는 합성 선율 × 요인별 ablation. 사용: node scripts/bench-lead.mjs [variant 이름 필터]
import { leadTrack, leadTrackV2 } from '../src/analysis/analyze.js';
import { makeMelody, truthOf, render, score, SR } from '../test/helpers/synth.js';

export const SCENARIOS = [
  { name: 'high-clean   (72-84)', reg: [72, 84], accomp: 'none' },
  { name: 'mid-clean    (60-71)', reg: [60, 71], accomp: 'none' },
  { name: 'lowmid-clean (48-59)', reg: [48, 59], accomp: 'none' },
  { name: 'low-clean    (36-47)', reg: [36, 47], accomp: 'none' },
  { name: 'high-strong  (72-84)', reg: [72, 84], accomp: 'strong' },
  { name: 'mid-strong   (60-71)', reg: [60, 71], accomp: 'strong' },
  { name: 'lowmid-strong(48-59)', reg: [48, 59], accomp: 'strong' },
  { name: 'low-strong   (40-52)', reg: [40, 52], accomp: 'strong' },
  { name: 'lowmid-weak  (48-59, lead 0.3)', reg: [48, 59], accomp: 'strong', lead: 0.3 },
  { name: 'fast16th-lowmid(1step@160)', reg: [48, 59], accomp: 'strong', lens: [1], bpm: 160 },
  { name: 'fast16th-mid  (1step@160)', reg: [60, 71], accomp: 'strong', lens: [1], bpm: 160 },
];
export function build(sc, seed = 3) {
  const steps = 64, notes = makeMelody({ steps, register: sc.reg, lens: sc.lens || [1, 2, 2, 4], seed });
  const { pcm, centers } = render({ notes, steps, bpm: sc.bpm || 140, accomp: sc.accomp, lead: sc.lead ?? 0.7 });
  return { pcm, centers, truth: truthOf(notes, steps) };
}
export const fmt = (r) => `rec ${(r.recall * 100).toFixed(0).padStart(3)}% oct+ ${(r.recallOct * 100).toFixed(0).padStart(3)}% prec ${isNaN(r.precision) ? ' – ' : (r.precision * 100).toFixed(0).padStart(3) + '%'} octErr ${(r.octErrRate * 100).toFixed(0).padStart(2)}% fp ${isNaN(r.fpRate) ? '–' : (r.fpRate * 100).toFixed(0)}%`;

if (import.meta.url === `file://${process.argv[1]}`) {
  const rms = (p) => Math.sqrt(p.reduce((a, v) => a + v * v, 0) / p.length);
  const VARIANTS = {
    baseline: {},
    'range 36-84': { lo: 36 },
    'no persist(3-frame min)': { persist: false },
    'no RMS gate': { gate: false },
    'no median smooth': { smooth: false },
    'conf 2.5 (threshold only)': { conf: 2.5 },
  };
  const V2 = {
    'V2 default': {},
    'V2 no whiten': { whiten: false },
    'V2 win2048': { winN: 2048 },
    'V2 range 48-84 (old range)': { lo: 48, hi: 84 },
    'V2 voiceConf 2.0': { voiceConf: 2.0 },
    'V2 voiceConf 4.5': { voiceConf: 4.5 },
  };
  const filter = process.argv[2];
  for (const [vn, o] of Object.entries(V2)) {
    if (filter && !vn.includes(filter)) continue;
    console.log(`\n### ${vn}`);
    let sum = { r: 0, p: 0, n: 0 };
    for (const sc of SCENARIOS) {
      const { pcm, centers, truth } = build(sc);
      const s = score(leadTrackV2(pcm, SR, centers, o).notes, truth);
      console.log(`${sc.name.padEnd(34)} ${fmt(s)}`); sum.r += s.recall; sum.p += isNaN(s.precision) ? 0 : s.precision; sum.n++;
    }
    console.log(`${'MEAN recall / precision'.padEnd(34)} ${(sum.r / sum.n * 100).toFixed(0)}% / ${(sum.p / sum.n * 100).toFixed(0)}%`);
  }
  if (filter && filter.startsWith('V2')) process.exit(0);
  for (const [vn, o] of Object.entries(VARIANTS)) {
    if (filter && !vn.includes(filter)) continue;
    console.log(`\n### ${vn}`);
    let sum = { r: 0, p: 0, n: 0, fp: 0 };
    for (const sc of SCENARIOS) {
      const { pcm, centers, truth } = build(sc);
      const det = leadTrack(pcm, SR, centers, o.conf ?? 4.0, rms(pcm) * 0.15, o);
      const s = score(det, truth);
      console.log(`${sc.name.padEnd(34)} ${fmt(s)}`);
      sum.r += s.recall; sum.p += isNaN(s.precision) ? 0 : s.precision; sum.n++;
    }
    console.log(`${'MEAN recall / precision'.padEnd(34)} ${(sum.r / sum.n * 100).toFixed(0)}% / ${(sum.p / sum.n * 100).toFixed(0)}%`);
  }
}
