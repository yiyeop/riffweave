// 정답 있는 합성 음악: 선율(MIDI/스텝) + 반주(드럼·베이스·코드). 분석기 평가용.
export const SR = 22050;
const hz = (m) => 440 * 2 ** ((m - 69) / 12);
export function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }

/** 랜덤 선율: register=[lo,hi] MIDI, 길이는 lens 중 선택(스텝 단위), 쉼표 확률 rest */
export function makeMelody({ steps = 64, register, lens = [1, 2], rest = 0.2, seed = 1 }) {
  const r = rng(seed), notes = [];
  let t = 0, prev = Math.round((register[0] + register[1]) / 2);
  while (t < steps) {
    const len = lens[Math.floor(r() * lens.length)];
    if (r() < rest) { t += len; continue; }
    // 인접 음 위주로 움직이는 현실적 선율(±5 반음)
    let m = prev + Math.round((r() - 0.5) * 10);
    m = Math.max(register[0], Math.min(register[1], m)); prev = m;
    notes.push({ midi: m, start: t, len }); t += len;
  }
  return notes;
}
/** 스텝별 정답(없으면 null): 음 길이의 앞 90%가 울리므로 스텝 중앙에서 울리는 음 */
export function truthOf(notes, steps) {
  const t = new Array(steps).fill(null);
  for (const n of notes) for (let i = n.start; i < Math.min(steps, n.start + n.len); i++) t[i] = n.midi;
  return t;
}

export function render({ notes, steps = 64, bpm = 140, lead = 0.7, accomp = 'none', timbre = 'saw', seed = 7 }) {
  const stepSec = 60 / bpm / 4, total = Math.round(stepSec * steps * SR) + SR / 2;
  const x = new Float32Array(total), r = rng(seed);
  const at = (j) => Math.round(j * stepSec * SR);
  // 리드: 배음이 풍부한 음색(saw 계열) + 짧은 어택/릴리즈
  for (const n of notes) {
    const f = hz(n.midi), i0 = at(n.start), len = Math.round(n.len * stepSec * SR * 0.92);
    const H = timbre === 'sine' ? 1 : 8;
    for (let i = 0; i < len && i0 + i < total; i++) {
      const t = i / SR, env = Math.min(1, t * 400) * Math.min(1, (len - i) / (0.01 * SR));
      let v = 0; for (let h = 1; h <= H; h++) if (f * h < SR / 2 - 200) v += Math.sin(2 * Math.PI * f * h * t) / h;
      x[i0 + i] += lead * 0.35 * env * v;
    }
  }
  if (accomp !== 'none') {
    const gainA = accomp === 'strong' ? 1 : 0.5;
    for (let j = 0; j < steps; j++) {
      const s = j % 16, i0 = at(j);
      if ([0, 7, 10].includes(s)) for (let i = 0; i < 0.18 * SR && i0 + i < total; i++) { const t = i / SR; x[i0 + i] += gainA * 0.9 * Math.sin(2 * Math.PI * (50 * t + 90 * (1 - Math.exp(-30 * t)) / 30)) * Math.exp(-14 * t); }
      if ([4, 12].includes(s)) for (let i = 0; i < 0.15 * SR && i0 + i < total; i++) { const t = i / SR; x[i0 + i] += gainA * 0.5 * (r() * 2 - 1) * Math.exp(-22 * t); }
      if (s % 2 === 0) { let p = 0; for (let i = 0; i < 0.04 * SR && i0 + i < total; i++) { const t = i / SR, nn = r() * 2 - 1; x[i0 + i] += gainA * 0.2 * (nn - p) * Math.exp(-90 * t); p = nn; } }
      if (s % 4 === 0) { const bm = [33, 33, 36, 31][Math.floor(j / 16) % 4]; for (let i = 0; i < stepSec * 3.6 * SR && i0 + i < total; i++) { const t = i / SR; x[i0 + i] += gainA * 0.4 * Math.sin(2 * Math.PI * hz(bm) * t) * Math.min(1, t * 80); } }
      if (s === 0) { // 코드 패드(지속, 다성) — 선율과 겹치는 대역
        const root = [57, 57, 60, 55][Math.floor(j / 16) % 4]; const dur = stepSec * 16;
        for (let i = 0; i < dur * SR && i0 + i < total; i++) { const t = i / SR; for (const iv of [0, 4, 7]) x[i0 + i] += gainA * 0.09 * (((hz(root + iv) * t) % 1) * 2 - 1); }
      }
    }
  }
  let mx = 0; for (const v of x) mx = Math.max(mx, Math.abs(v)); for (let i = 0; i < total; i++) x[i] = (x[i] / mx) * 0.8;
  return { pcm: x, stepSec, centers: Array.from({ length: steps }, (_, j) => (j + 0.5) * stepSec * SR) };
}

/** 평가: 정답 스텝 recall(정확) / recall(옥타브 허용) / precision / 옥타브 오류율 / 정답 없는 스텝의 오검출 */
export function score(det, truth) {
  let nT = 0, hit = 0, hitOct = 0, octErr = 0, nDet = 0, detOk = 0, silentSteps = 0, fp = 0;
  truth.forEach((t, i) => {
    const d = det[i];
    if (d != null) nDet++;
    if (t == null) { silentSteps++; if (d != null) fp++; return; }
    nT++;
    if (d === t) { hit++; hitOct++; detOk++; } else if (d != null && (d - t) % 12 === 0) { hitOct++; octErr++; }
  });
  return { recall: nT ? hit / nT : NaN, recallOct: nT ? hitOct / nT : NaN, precision: nDet ? detOk / nDet : NaN, octErrRate: nT ? octErr / nT : NaN, fpRate: silentSteps ? fp / silentSteps : NaN, nT };
}
