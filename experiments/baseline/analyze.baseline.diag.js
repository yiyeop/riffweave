export const __diag = [];
// dsp-lite 분석기: mono Float32 PCM(22050Hz) -> 템포/드럼 패턴/베이스·리드 음 -> Strudel 코드.
// 순수 JS(브라우저·Node 공용). 서버/클라이언트 어디서든 같은 함수를 쓰도록 converter 뒤에 숨긴다.
//
// 한계(의도적 단순화): 원곡 재현이 아니라 "요약 스케치"이다.
//  - 드럼은 대역 에너지(저/중/고)의 onset 을 kick/snare/hat 으로 단순 매핑한 1마디 합의 패턴
//  - 음은 YIN 단음 피치 추적(베이스, 리드 각 1성부). 화음·보컬·가사·음색은 다루지 않음
//  - 마디 시작(다운비트)은 추정하지 않고 비트 위상만 사용, 4/4 고정, 70~160 BPM
//  - 음악 판별은 휴리스틱(무음/잡음/비주기 구조 제거). 말소리·효과음 구분은 보장하지 않음
export const ANALYSIS_SR = 22050;
const N = 1024, HOP = 512;

function makeFFT(n) {
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2), rev = new Uint32Array(n);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / n); sin[i] = -Math.sin((2 * Math.PI * i) / n); }
  const bits = Math.log2(n);
  for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b); rev[i] = r; }
  return (re, im) => {
    for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let i = 0; i < n; i += size) for (let j = 0, k = 0; j < half; j++, k += step) {
        const a = i + j, b = a + half;
        const tr = re[b] * cos[k] - im[b] * sin[k], ti = re[b] * sin[k] + im[b] * cos[k];
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
  };
}

function onePole(x, hz, sr) {
  const a = 1 - Math.exp((-2 * Math.PI * hz) / sr), y = new Float32Array(x.length);
  let s = 0; for (let i = 0; i < x.length; i++) { s += a * (x[i] - s); y[i] = s; }
  return y;
}
const lowpass = (x, hz, sr) => onePole(onePole(x, hz, sr), hz, sr);
function highpass(x, hz, sr) { const lp = lowpass(x, hz, sr), y = new Float32Array(x.length); for (let i = 0; i < x.length; i++) y[i] = x[i] - lp[i]; return y; }
const rmsOf = (x, s = 0, e = x.length) => { let a = 0; for (let i = s; i < e; i++) a += x[i] * x[i]; return Math.sqrt(a / Math.max(1, e - s)); };

/** YIN: 단음 f0. 못 찾으면 null */
function yin(x, center, W, fmin, fmax, sr, thr = 0.15) {
  const start = Math.round(center - W / 2), tauMin = Math.floor(sr / fmax), tauMax = Math.ceil(sr / fmin);
  if (start < 0 || start + W + tauMax >= x.length) return null;
  const d = new Float64Array(tauMax + 1);
  for (let tau = 1; tau <= tauMax; tau++) { let s = 0; for (let j = 0; j < W; j++) { const v = x[start + j] - x[start + j + tau]; s += v * v; } d[tau] = s; }
  const c = new Float64Array(tauMax + 1); c[0] = 1; let run = 0;
  for (let tau = 1; tau <= tauMax; tau++) { run += d[tau]; c[tau] = run ? (d[tau] * tau) / run : 1; }
  for (let tau = Math.max(2, tauMin); tau < tauMax; tau++) {
    if (c[tau] < thr) {
      while (tau + 1 < tauMax && c[tau + 1] < c[tau]) tau++;
      const a = c[tau - 1], b = c[tau], g = c[tau + 1], den = a - 2 * b + g;
      const t = den ? tau + (a - g) / (2 * den) : tau;
      return { f0: sr / t, conf: 1 - c[tau] };
    }
  }
  return null;
}
const NAMES = ['c', 'c#', 'd', 'd#', 'e', 'f', 'f#', 'g', 'g#', 'a', 'a#', 'b'];
const midiName = (m) => `${NAMES[((m % 12) + 12) % 12]}${Math.floor(m / 12) - 1}`;
const toMidi = (f) => Math.round(69 + 12 * Math.log2(f / 440));

/**
 * 메인 리드(멜로디) 추적: 믹스에서 YIN 은 보컬/신스 위에서 잘 안 잡히므로 "배음 합산 살리언스"를 쓴다.
 *  - 4096 FFT 크기 스펙트럼을 앞·뒤 프레임과 min() 해서 지속되는 성분만 남김(드럼 등 순간 소리 억제)
 *  - 후보 음(MIDI 48~84) 각각에 대해 1~6배음의 크기를 가중 합산 -> 가장 큰 음을 선택
 *  - 1위 살리언스가 평균 대비 충분히 뚜렷할 때만 채택하고, 3스텝 중앙값으로 튀는 음을 정리
 */
export const LEAD_MIN_CONF = Number(process.env.LEAD_MIN_CONF) || 4.0; // 데모 정답 음 100% 일치, ETA 약 50% 구간에서 안정적으로 검출되는 값
const LEAD_N = 4096, LEAD_MIDI = [48, 84];
function leadTrack(pcm, sr, centers, minConf, gateRms) {
  const fft = makeFFT(LEAD_N), re = new Float64Array(LEAD_N), im = new Float64Array(LEAD_N);
  const win = new Float64Array(LEAD_N); for (let i = 0; i < LEAD_N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (LEAD_N - 1));
  const half = LEAD_N / 2, binHz = sr / LEAD_N, H = 6;
  const spec = (c) => {
    const out = new Float64Array(half), s0 = Math.round(c - half);
    for (let i = 0; i < LEAD_N; i++) { const k = s0 + i; re[i] = (k >= 0 && k < pcm.length ? pcm[k] : 0) * win[i]; im[i] = 0; }
    fft(re, im);
    for (let k = 0; k < half; k++) out[k] = Math.hypot(re[k], im[k]);
    return out;
  };
  const raw = centers.map((c) => {
    if (c < half || c + half > pcm.length) { __diag.push(null); return null; }
    if (rmsOf(pcm, Math.round(c - 1024), Math.round(c + 1024)) < gateRms) { __diag.push({ gated: true }); return null; }
    const a = spec(c - 1024), b = spec(c), d = spec(c + 1024);
    const pm = new Float64Array(half); for (let k = 0; k < half; k++) pm[k] = Math.min(a[k], b[k], d[k]);
    const sal = [];
    for (let m = LEAD_MIDI[0]; m <= LEAD_MIDI[1]; m++) {
      const f0 = 440 * 2 ** ((m - 69) / 12); let sum = 0;
      for (let h = 1; h <= H; h++) {
        const k = Math.round((f0 * h) / binHz); if (k + 1 >= half) break;
        sum += (pm[k - 1] * 0.5 + pm[k] + pm[k + 1] * 0.5) / (h ** 0.7); // 배음이 높을수록 가중치 감소
      }
      sal.push(sum);
    }
    const mean = sal.reduce((x, y) => x + y, 0) / sal.length;
    let bi = 0; for (let i = 1; i < sal.length; i++) if (sal[i] > sal[bi]) bi = i;
    // 옥타브 오류 보정: 한 옥타브 아래의 살리언스가 거의 같으면 아래 음을 기본음으로 본다
    if (bi >= 12 && sal[bi - 12] >= 0.8 * sal[bi]) bi -= 12;
    __diag.push({ midi: LEAD_MIDI[0] + bi, conf: sal[bi] / (mean + 1e-9) });
    return sal[bi] / (mean + 1e-9) >= minConf ? LEAD_MIDI[0] + bi : null;
  });
  // 3스텝 중앙값: 한 스텝만 튀는 음 제거 + 한 스텝 끊김 메우기
  return raw.map((v, i) => {
    const w = [raw[i - 1], v, raw[i + 1]].filter((x) => x != null);
    if (v == null) return w.length === 2 && w[0] === w[1] ? w[0] : null;
    if (w.length === 1) return null;
    return w.sort((x, y) => x - y)[Math.floor(w.length / 2)];
  });
}

function pickPeaks(f, minRatio = 0.15) {
  const mx = Math.max(...f, 1e-9), peaks = [], W = 8;
  for (let t = 2; t < f.length - 2; t++) {
    if (!(f[t] >= f[t - 1] && f[t] > f[t + 1] && f[t] >= f[t - 2] && f[t] > f[t + 2])) continue;
    let m = 0, c = 0; for (let k = Math.max(0, t - W); k <= Math.min(f.length - 1, t + W); k++) { m += f[k]; c++; }
    if (f[t] > (m / c) * 1.6 && f[t] > mx * minRatio) peaks.push(t);
  }
  return peaks;
}

/** 동기 실행 (테스트/스크립트용) */
export function analyze(pcm, sr = ANALYSIS_SR) {
  const it = analyzeSteps(pcm, sr);
  for (let r = it.next(); ; r = it.next()) if (r.done) return r.value;
}
/** 단계 알림용 비동기 실행: 단계 사이에 이벤트 루프를 양보해 진행 상황 조회가 응답할 수 있게 한다 */
export async function analyzeAsync(pcm, onStep, sr = ANALYSIS_SR) {
  const it = analyzeSteps(pcm, sr);
  for (let r = it.next(); ; r = it.next()) {
    if (r.done) return r.value;
    onStep?.(r.value);
    await new Promise((res) => setImmediate(res));
  }
}
function* analyzeSteps(pcm, sr = ANALYSIS_SR) {
  const LIMITS = [
    '원곡을 그대로 재현하지 않는 요약 스케치입니다(드럼 1마디 합의 패턴 + 베이스/리드 단음 추적).',
    '화음·보컬·음색은 분석하지 않습니다. 4/4, 70~160BPM 가정, 마디 시작은 추정하지 않습니다.',
    '음악 판별은 휴리스틱이라 말소리·효과음 구분을 보장하지 않습니다.',
  ];
  if (sr !== ANALYSIS_SR) throw new Error(`analyze 는 ${ANALYSIS_SR}Hz mono PCM 만 받습니다.`);
  const len = pcm.length, seconds = len / sr;
  const rms = rmsOf(pcm); let peak = 0; for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(pcm[i]));
  const base = { limits: LIMITS, seconds, rms, peak };
  if (len < sr || peak < 0.01 || rms < 0.003) return { ...base, isMusic: false, reason: 'silent_or_too_short' };

  yield 'spectrum';
  // ---- STFT: 대역 flux, 평탄도 ----
  const fft = makeFFT(N), re = new Float64Array(N), im = new Float64Array(N);
  const win = new Float64Array(N); for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
  const frames = Math.floor((len - N) / HOP) + 1, fps = sr / HOP;
  const bands = { low: [2, 8], mid: [16, 140], high: [280, 465] };
  const breadth = { low: new Float64Array(0), mid: new Float64Array(0) }; breadth.low = new Float64Array(frames); breadth.mid = new Float64Array(frames);
  const flux = { low: new Float64Array(frames), mid: new Float64Array(frames), high: new Float64Array(frames) };
  const flat = [], prev = new Float64Array(N / 2);
  for (let t = 0; t < frames; t++) {
    for (let i = 0; i < N; i++) { re[i] = pcm[t * HOP + i] * win[i]; im[i] = 0; }
    fft(re, im);
    let lg = 0, am = 0, cnt = 0;
    for (let k = 0; k < N / 2; k++) {
      const mag = Math.hypot(re[k], im[k]), lm = Math.log1p(mag);
      for (const b in bands) if (k >= bands[b][0] && k <= bands[b][1] && t > 0) { const dl = Math.max(0, lm - prev[k]); flux[b][t] += dl; if (breadth[b] && dl > 0.5) breadth[b][t]++; }
      prev[k] = lm;
      if (k >= 5 && k < 400) { const p = mag * mag + 1e-12; lg += Math.log(p); am += p; cnt++; }
    }
    if (rmsOf(pcm, t * HOP, t * HOP + N) > 0.05 * peak) flat.push(Math.exp(lg / cnt) / (am / cnt));
  }
  flat.sort((a, b) => a - b);
  const flatness = flat.length ? flat[Math.floor(flat.length / 2)] : 1;

  yield 'tempo';
  // ---- 템포/위상 ----
  const env = new Float64Array(frames);
  for (let t = 0; t < frames; t++) env[t] = flux.low[t] + flux.mid[t] + flux.high[t];
  const ma = new Float64Array(frames), R = Math.round(fps * 0.5);
  for (let t = 0; t < frames; t++) { let s = 0, c = 0; for (let k = Math.max(0, t - R); k <= Math.min(frames - 1, t + R); k++) { s += env[k]; c++; } ma[t] = s / c; }
  const e2 = env.map((v, t) => Math.max(0, v - ma[t]));
  const acf = (lag) => { const l = Math.floor(lag), fr = lag - l; let a = 0, b = 0; for (let t = 0; t + l + 1 < frames; t++) { a += e2[t] * e2[t + l]; b += e2[t] * e2[t + l + 1]; } return a * (1 - fr) + b * fr; };
  const acf0 = acf(0) || 1;
  let bestBpm = 100, bestScore = -1, bestAc = 0;
  for (let bpm = 70; bpm <= 160; bpm += 0.5) {
    const lag = (60 / bpm) * fps, ac = acf(lag) / acf0, s = ac + 0.5 * (acf(lag * 2) / acf0);
    if (s > bestScore) { bestScore = s; bestBpm = bpm; bestAc = ac; }
  }
  const beatStrength = bestAc;
  // 미세 조정 + 위상 (comb 합)
  let tempo = bestBpm, phase = 0, combBest = -1;
  const at = (x) => { const i = Math.floor(x); return i < 0 || i + 1 >= frames ? 0 : e2[i] * (1 - (x - i)) + e2[i + 1] * (x - i); };
  for (let bpm = bestBpm - 1.5; bpm <= bestBpm + 1.5; bpm += 0.05) {
    const lag = (60 / bpm) * fps;
    for (let o = 0; o < lag; o += 0.5) {
      let s = 0, c = 0; for (let x = o; x < frames - 1; x += lag) { s += at(x); c++; }
      s /= c; if (s > combBest) { combBest = s; tempo = bpm; phase = o; }
    }
  }
  const lagF = (60 / tempo) * fps, stepF = lagF / 4, stepSec = 60 / tempo / 4;
  // 다운비트 휴리스틱: 킥이 많고 스네어가 적은 박을 마디 첫 박으로 본다 (확정 아님)
  const peaksBy = { low: pickPeaks(breadth.low, 0.4), mid: pickPeaks(breadth.mid, 0.4), high: pickPeaks(flux.high, 0.15) };
  let bestK = 0, bestDb = -Infinity;
  for (let k = 0; k < 4; k++) {
    let sc = 0;
    for (const [b, w] of [['low', 1], ['mid', -1]]) for (const t of peaksBy[b]) {
      const pos = (t - phase) / stepF, j = Math.round(pos);
      if (Math.abs(pos - j) <= 0.4 && ((j - 4 * k) % 16 + 16) % 16 === 0) sc += w;
    }
    if (sc > bestDb) { bestDb = sc; bestK = k; }
  }
  phase += bestK * 4 * stepF;
  const totalSteps = Math.floor((frames - phase) / stepF), bars = Math.max(1, Math.min(32, Math.floor(totalSteps / 16) + (totalSteps % 16 >= 8 ? 1 : 0)));

  yield 'pitch';
  // ---- 피치 (YIN, 스텝마다) ----
  const bassSig = lowpass(pcm, 250, sr), leadSig = highpass(pcm, 300, sr);
  const bassRms = rmsOf(bassSig), leadRms = rmsOf(leadSig);
  const track = (sig, g, fmin, fmax) => {
    const out = [];
    for (let j = 0; j < bars * 16; j++) {
      const center = (phase * HOP + (j + 0.5) * stepF * HOP) + N / 2;
      const s0 = Math.round(center - 512);
      if (s0 < 0 || s0 + 1024 > len || rmsOf(sig, s0, s0 + 1024) < g * 0.35) { out.push(null); continue; }
      const r = yin(sig, center, 1024, fmin, fmax, sr);
      out.push(r ? toMidi(r.f0) : null);
    }
    return out;
  };
  const bass = track(bassSig, bassRms, 40, 250);
  const leadYin = track(leadSig, leadRms, 200, 1200); // 음악 판별 지표 전용(주기성 기반). 출력 멜로디는 아래 살리언스 방식
  const centers = Array.from({ length: bars * 16 }, (_, j) => phase * HOP + (j + 0.5) * stepF * HOP + N / 2);
  const lead = leadTrack(pcm, sr, centers, LEAD_MIN_CONF, rms * 0.15);
  const voiced = (a) => a.filter((v) => v != null).length / a.length;
  const stable = (a) => { let same = 0, pairs = 0; for (let i = 1; i < a.length; i++) if (a[i] != null && a[i - 1] != null) { pairs++; if (a[i] === a[i - 1]) same++; } return pairs ? same / pairs : 0; };
  const voicedFrac = Math.max(voiced(bass), voiced(leadYin)), stability = Math.max(stable(bass), stable(leadYin));
  const metrics = { bpm: Math.round(tempo * 10) / 10, beatStrength, flatness, voicedFrac, stability, bars };

  // ---- 음악 판별 ----
  if (flatness > 0.35 && voicedFrac < 0.2) return { ...base, metrics, isMusic: false, reason: 'noise_like' };
  if (!(beatStrength >= 0.4 || (beatStrength >= 0.2 && stability >= 0.3) || (voicedFrac >= 0.3 && stability >= 0.4))) return { ...base, metrics, isMusic: false, reason: 'no_rhythmic_or_tonal_structure' };

  yield 'drums';
  // ---- 드럼 onset: 대역별로 16스텝 격자에 배정 (마디별 보존 -> 루프 구간 선택 시 재집계) ----
  const hits = { bd: new Array(bars * 16).fill(0), sd: new Array(bars * 16).fill(0), hh: new Array(bars * 16).fill(0) };
  const voice = { low: 'bd', mid: 'sd', high: 'hh' };
  for (const b of Object.keys(voice)) {
    for (const t of peaksBy[b]) { // kick/snare 는 '넓은 대역이 동시에 튀는' 프레임만 센다 (peaksBy 가 breadth 기반)
      const pos = (t - phase) / stepF, j = Math.round(pos);
      if (j < 0 || j >= bars * 16 || Math.abs(pos - j) > 0.4) continue;
      hits[voice[b]][j] = 1;
    }
  }
  yield 'code';
  const analysis = { tempo, bars, phaseSec: (phase * HOP) / sr, barSec: 16 * stepSec, bass, lead, hits };
  const code = buildCode(analysis);
  if (!code) return { ...base, metrics, isMusic: false, reason: 'nothing_to_transcribe' };
  return { ...base, metrics, isMusic: true, code, analysis, tracks: { drums: drumPatterns(analysis, 0, bars), bass, lead } };
}

/** 선택한 마디 구간의 드럼 합의 패턴 (마디 내 16스텝). 스네어가 있는 스텝에서는 킥을 뺀다(스네어 저역 오검출 방지). */
export function drumPatterns(a, fromBar, nBars) {
  const out = {};
  const need = Math.max(1, Math.ceil(0.4 * nBars));
  for (const v of ['bd', 'sd', 'hh']) {
    const pat = [];
    for (let s = 0; s < 16; s++) {
      let c = 0;
      for (let b = fromBar; b < fromBar + nBars; b++) c += a.hits[v][b * 16 + s] ? 1 : 0;
      pat.push(c >= need ? v : '~');
    }
    if (pat.some((x) => x !== '~')) out[v] = pat;
  }
  if (out.sd && out.bd) out.bd = out.bd.map((x, i) => (out.sd[i] !== '~' ? '~' : x));
  if (out.bd && out.bd.every((x) => x === '~')) delete out.bd;
  return out;
}

/**
 * 분석 결과(analysis)에서 Strudel 코드를 만든다. fromBar/bars 로 "루프로 쓸 마디 구간"을 고를 수 있다.
 * 파트별 섹션 주석을 붙이고, 줄 정렬은 safe-code 포매터가 담당한다.
 */
export const MAX_CODE_BARS = 16; // 모바일에서도 읽을 수 있게 음 패턴은 최대 16마디까지만 코드에 담는다
export function buildCode(a, { fromBar = 0, bars: nBars = a.bars } = {}) {
  const n = Math.min(nBars, MAX_CODE_BARS, a.bars - fromBar);
  if (n < 1 || fromBar < 0) return null;
  const isLoop = fromBar > 0 || n < a.bars;
  const voicedIn = (arr) => { const part = arr.slice(fromBar * 16, (fromBar + n) * 16); return part.filter((v) => v != null).length / part.length; };
  const seq = (arr) => {
    const bs = [];
    for (let b = fromBar; b < fromBar + n; b++) {
      const parts = []; let prev = null;
      for (let j = 0; j < 16; j++) { const m = arr[b * 16 + j]; parts.push(m == null ? '~' : m === prev ? '_' : midiName(m)); prev = m; }
      bs.push(parts.every((x) => x === '~') ? '~' : `[${parts.join(' ')}]`); // 쉬는 마디는 '~' 하나
    }
    return `<${bs.join(' ')}>`;
  };
  const t0 = a.phaseSec + fromBar * a.barSec, t1 = t0 + n * a.barSec;
  const lines = ['// Riffweave 자동 분석 초안 (dsp-lite)', '// 원곡 재현이 아닌 요약 스케치입니다'];
  if (isLoop) lines.push(`// 루프: 마디 ${fromBar + 1}~${fromBar + n} (구간 내 ${t0.toFixed(1)}~${t1.toFixed(1)}초)`);
  lines.push('// ── 템포 ──', `// 추정 ${Math.round(a.tempo)}BPM · ${a.bars}마디${!isLoop && a.bars > MAX_CODE_BARS ? ` · 음은 앞 ${MAX_CODE_BARS}마디만` : ''}`,
    `setcps(${Number((a.tempo / 240).toFixed(4))})`);
  const drums = drumPatterns(a, fromBar, n);
  if (drums.bd || drums.sd || drums.hh) {
    lines.push('// ── 드럼 ──  (킥 / 스네어 / 하이햇)');
    if (drums.bd) lines.push(`$: s("${drums.bd.join(' ')}").gain(0.9)`);
    if (drums.sd) lines.push(`$: s("${drums.sd.join(' ')}").gain(0.7)`);
    if (drums.hh) lines.push(`$: s("${drums.hh.join(' ')}").gain(0.4)`);
  }
  if (voicedIn(a.bass) >= 0.1) lines.push('// ── 베이스 ──', `$: note("${seq(a.bass)}").s("sawtooth").lpf(500).gain(0.6)`);
  if (voicedIn(a.lead) >= 0.1) lines.push('// ── 리드 ──', `$: note("${seq(a.lead)}").s("triangle").gain(0.5)`);
  return lines.some((l) => l.startsWith('$:')) ? lines.join('\n') : null;
}
