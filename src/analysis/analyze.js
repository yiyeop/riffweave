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
/** 단음 YIN 트랙(스텝 중심마다 MIDI|null). sig 는 사전 필터링된 신호, g 는 신호 RMS(게이트 기준) */
export function yinTrack(sig, sr, centers, g, fmin, fmax) {
  const len = sig.length;
  return centers.map((center) => {
    const s0 = Math.round(center - 512);
    if (s0 < 0 || s0 + 1024 > len || rmsOf(sig, s0, s0 + 1024) < g * 0.35) return null;
    const r = yin(sig, center, 1024, fmin, fmax, sr);
    return r ? toMidi(r.f0) : null;
  });
}
export const bassSignal = (pcm, sr) => lowpass(pcm, 250, sr);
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
export function leadTrack(pcm, sr, centers, minConf, gateRms, opts = {}) {
  const { lo = LEAD_MIDI[0], hi = LEAD_MIDI[1], persist = true, smooth = true, gate = true } = opts;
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
    if (c < half || c + half > pcm.length) return null;
    if (gate && rmsOf(pcm, Math.round(c - 1024), Math.round(c + 1024)) < gateRms) return null;
    const pm = new Float64Array(half);
    if (persist) { const a = spec(c - 1024), b = spec(c), d = spec(c + 1024); for (let k = 0; k < half; k++) pm[k] = Math.min(a[k], b[k], d[k]); }
    else pm.set(spec(c));
    const sal = [];
    for (let m = lo; m <= hi; m++) {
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
    return sal[bi] / (mean + 1e-9) >= minConf ? lo + bi : null;
  });
  if (!smooth) return raw;
  // 3스텝 중앙값: 한 스텝만 튀는 음 제거 + 한 스텝 끊김 메우기
  return raw.map((v, i) => {
    const w = [raw[i - 1], v, raw[i + 1]].filter((x) => x != null);
    if (v == null) return w.length === 2 && w[0] === w[1] ? w[0] : null;
    if (w.length === 1) return null;
    return w.sort((x, y) => x - y)[Math.floor(w.length / 2)];
  });
}

/**
 * 리드 추적 V2 (DSP 근본 개선):
 *  1) 스펙트럼 화이트닝: 각 bin 을 주변 평균으로 나눠 "튀는 성분"만 남김 -> 킥·베이스·넓은 대역 에너지가 낮은 선율을 가리는 현상 완화
 *  2) 3프레임 min(지속성) 제거: 짧은 음/약한 음의 살리언스를 깎던 원인. 대신 화이트닝+Viterbi 로 반주 잡음을 억제
 *  3) 음역 확대(기본 C2~C7): 음역 밖 음이 한 옥타브 위로 잘못 잡히던(옥타브 오류) 문제 해결
 *  4) Viterbi 추적: 상태 = {무성, 후보음 top-K}. 확신도에서 얻은 점수 + 음 연속성/온셋 비용으로 최적 경로 -> 1스텝 음은 확신도가 충분하면 보존, 약한 잡음은 제거
 *  5) 진단 출력: 스텝마다 raw 최상위 음/확신도(raw)와 최종 경로(filtered) 를 함께 반환
 */
export const LEAD_V2 = { lo: 41, hi: 96, winN: 4096, H: 8, topK: 3, voiceConf: 3.0, onCost: 0.3, offCost: 0.3, jumpCost: 0.12, whiten: false, mask: null, maskBelow: 44 };
export function leadTrackV2(pcm, sr, centers, opt = {}) {
  const o = { ...LEAD_V2, ...opt }, NL = o.winN, half = NL / 2, binHz = sr / NL;
  const fft = makeFFT(NL), re = new Float64Array(NL), im = new Float64Array(NL);
  const win = new Float64Array(NL); for (let i = 0; i < NL; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (NL - 1));
  const nCand = o.hi - o.lo + 1;
  const frames = centers.map((c, idx) => {
    if (c < half || c + half > pcm.length) return null;
    const s0 = Math.round(c - half);
    for (let i = 0; i < NL; i++) { re[i] = pcm[s0 + i] * win[i]; im[i] = 0; }
    fft(re, im);
    const m = new Float64Array(half); for (let k = 0; k < half; k++) m[k] = Math.hypot(re[k], im[k]);
    let w = m;
    if (o.whiten) { // 주변 평균 대비 비율 (이동평균: 누적합으로 O(n))
      const cs = new Float64Array(half + 1); for (let k = 0; k < half; k++) cs[k + 1] = cs[k] + m[k];
      w = new Float64Array(half);
      for (let k = 1; k < half; k++) {
        const W = Math.max(3, Math.round(k * 0.1)), a = Math.max(0, k - W), b = Math.min(half, k + W + 1);
        const env = (cs[b] - cs[a]) / (b - a);
        w[k] = Math.min(10, Math.max(0, m[k] / (env + 1e-9) - 1));
      }
    }
    const sal = new Float64Array(nCand);
    for (let i = 0; i < nCand; i++) {
      const f0 = 440 * 2 ** ((o.lo + i - 69) / 12); let sum = 0;
      for (let h = 1; h <= o.H; h++) {
        const k = Math.round((f0 * h) / binHz); if (k + 1 >= half) break;
        sum += Math.max(w[k - 1], w[k], w[k + 1]) / (h ** 0.6); // 인접 bin 중 최대: 양자화/약한 비조화 허용
      }
      sal[i] = sum;
    }
    let mean = 0; for (const v of sal) mean += v; mean /= nCand;
    // 베이스 마스킹: 같은 스텝의 베이스 음(및 그 1·2옥타브 위)은 베이스의 배음일 가능성이 커서 리드 후보에서 제외
    // (베이스 트랙이 선율 자체를 잡는 경우를 피하려고 베이스가 실제 저역(maskBelow 미만)일 때만 적용)
    const bm0 = o.mask ? o.mask[idx] : null, bm = bm0 != null && bm0 < o.maskBelow ? bm0 : null;
    const order = [...sal.keys()].sort((a, b) => sal[b] - sal[a]).filter((i) => bm == null || ![0, 12, 24].includes(o.lo + i - bm));
    const cand = [];
    for (const i of order) { // 인접 반음 중복 제거하며 top-K
      if (cand.every((c) => Math.abs(c.i - i) > 1)) cand.push({ i, midi: o.lo + i, conf: sal[i] / (mean + 1e-9) });
      if (cand.length >= o.topK) break;
    }
    // 옥타브 보정: 한 옥타브 아래 살리언스가 거의 같으면 기본음은 아래
    const top = cand[0];
    if (top && top.i >= 12 && sal[top.i - 12] >= 0.8 * sal[top.i]) { top.i -= 12; top.midi -= 12; top.conf = sal[top.i] / (mean + 1e-9); }
    return { cand, raw: top ? { midi: top.midi, conf: top.conf } : null };
  });
  // Viterbi: 상태 0 = 무성, 1..K = 후보. 점수 = log(conf/voiceConf) (확신도가 기준 이상이면 +)
  const T = frames.length, K = o.topK + 1, NEG = -1e9;
  const score = Array.from({ length: T }, () => new Float64Array(K).fill(NEG)), back = Array.from({ length: T }, () => new Int8Array(K).fill(0));
  const emit = (t, j) => (j === 0 ? 0 : frames[t]?.cand[j - 1] ? Math.log(frames[t].cand[j - 1].conf / o.voiceConf) : NEG);
  for (let t = 0; t < T; t++) for (let j = 0; j < K; j++) {
    const e = emit(t, j); if (e <= NEG / 2) continue;
    if (t === 0) { score[t][j] = e - (j ? o.onCost : 0); continue; }
    let best = NEG, bi = 0;
    for (let i = 0; i < K; i++) {
      if (score[t - 1][i] <= NEG / 2) continue;
      let tr = 0;
      if (i === 0 && j > 0) tr = -o.onCost; else if (i > 0 && j === 0) tr = -o.offCost;
      else if (i > 0 && j > 0) tr = -o.jumpCost * Math.min(7, Math.abs(frames[t].cand[j - 1].midi - frames[t - 1].cand[i - 1].midi));
      const v = score[t - 1][i] + tr; if (v > best) { best = v; bi = i; }
    }
    score[t][j] = best + e; back[t][j] = bi;
  }
  let j = 0, bestEnd = NEG; for (let i = 0; i < K; i++) if (score[T - 1][i] > bestEnd) { bestEnd = score[T - 1][i]; j = i; }
  const notes = new Array(T).fill(null);
  for (let t = T - 1; t >= 0; t--) { if (j > 0) notes[t] = frames[t].cand[j - 1].midi; j = back[t][j]; }
  return { notes, raw: frames.map((f) => f?.raw ?? null) };
}

/** Basic Pitch 노트 이벤트({start,end,midi,amp}, 초)에서 스텝 중심 시각에 울리는 노트 중 amp 최대인 음 = 선율. (선택 규칙은 한계: 다성 음악에서는 최상위/최대 음이 선율이 아닐 수 있다) */
export function bpMelody(notes, centers, sr = ANALYSIS_SR) {
  return centers.map((c) => {
    const t = c / sr; let best = null;
    for (const n of notes) if (n.start <= t && t < n.end && (!best || n.amp > best.amp)) best = n;
    return best ? best.midi : null;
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
export function analyze(pcm, sr = ANALYSIS_SR, ctx = {}) {
  const it = analyzeSteps(pcm, sr, ctx);
  for (let r = it.next(); ; r = it.next()) if (r.done) return r.value;
}
/** 단계 알림용 비동기 실행: 단계 사이에 이벤트 루프를 양보해 진행 상황 조회가 응답할 수 있게 한다 */
export async function analyzeAsync(pcm, onStep, sr = ANALYSIS_SR, ctx = {}) {
  const it = analyzeSteps(pcm, sr, ctx);
  for (let r = it.next(); ; r = it.next()) {
    if (r.done) return r.value;
    onStep?.(r.value);
    await new Promise((res) => setImmediate(res));
  }
}
/**
 * ctx.mode: 'fast'(기본, 기존 알고리즘 그대로) | 'sensitive'(DSP V2 리드 추적, 실험) | 'quality'(Demucs stem 입력)
 * quality 일 때 pcm 은 "리듬 기준 신호(드럼 stem)" 이고, ctx.stems = {bass, vocals, other}(모두 mono 22.05kHz),
 *   ctx.bp = {vocals:[note], other:[note]}(Basic Pitch 노트 이벤트, 선택) 를 받는다. 음악 판별은 mix 분석(1차 패스)에서 이미 끝났으므로 건너뛴다(ctx.skipGate).
 */
function* analyzeSteps(pcm, sr = ANALYSIS_SR, ctx = {}) {
  const mode = ctx.mode || 'fast', stems = ctx.stems || null;
  const LIMITS = [
    '원곡을 그대로 재현하지 않는 요약 스케치입니다(드럼 1마디 합의 패턴 + 베이스/리드 단음 추적).',
    '화음·보컬·음색은 분석하지 않습니다. 4/4, 70~160BPM 가정, 마디 시작은 추정하지 않습니다.',
    '음악 판별은 휴리스틱이라 말소리·효과음 구분을 보장하지 않습니다.',
  ];
  if (sr !== ANALYSIS_SR) throw new Error(`analyze 는 ${ANALYSIS_SR}Hz mono PCM 만 받습니다.`);
  const len = pcm.length, seconds = len / sr;
  const rms = rmsOf(pcm); let peak = 0; for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(pcm[i]));
  const base = { limits: LIMITS, seconds, rms, peak };
  if (!ctx.skipGate && (len < sr || peak < 0.01 || rms < 0.003)) return { ...base, isMusic: false, reason: 'silent_or_too_short' };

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
  // 1) 자기상관으로 거친 후보(서로 4BPM 이상 떨어진 상위 3개) — 후보가 하나뿐이면 3~4BPM 빗나갈 때 진짜 템포에 도달하지 못해
  //    마디가 지날수록 타격이 격자 위에서 미끄러진다(실제 사례: 146.0BPM 곡을 142.9로 잡아 킥·스네어가 16칸에 흩어짐)
  const cand = [];
  for (let bpm = 70; bpm <= 160; bpm += 0.5) {
    const lag = (60 / bpm) * fps, ac = acf(lag) / acf0;
    cand.push({ bpm, ac, score: ac + 0.5 * (acf(lag * 2) / acf0) });
  }
  cand.sort((a, b) => b.score - a.score);
  const coarse = [];
  for (const c of cand) { if (coarse.every((q) => Math.abs(q.bpm - c.bpm) > 4)) coarse.push(c); if (coarse.length >= 3) break; }
  const beatStrength = coarse[0].ac;
  // 2) 각 후보 주변 ±5BPM 을 comb 합(박 격자에서의 평균 온셋 세기)으로 정밀 탐색 + 위상. 가장 잘 맞는 템포 선택
  let tempo = coarse[0].bpm, phase = 0, combBest = -1;
  const at = (x) => { const i = Math.floor(x); return i < 0 || i + 1 >= frames ? 0 : e2[i] * (1 - (x - i)) + e2[i + 1] * (x - i); };
  for (const c of coarse) {
    for (let bpm = c.bpm - 5; bpm <= c.bpm + 5; bpm += 0.1) {
      if (bpm < 70 || bpm > 160) continue;
      const lag = (60 / bpm) * fps;
      for (let o = 0; o < lag; o += 0.5) {
        let sum = 0, n = 0; for (let x = o; x < frames - 1; x += lag) { sum += at(x); n++; }
        sum /= n; if (sum > combBest) { combBest = sum; tempo = bpm; phase = o; }
      }
    }
  }
  // 3) 옥타브 가드: 정밀 탐색이 절반 템포(박 하나 걸러)를 고르는 경우가 있어, 2배 템포의 적합도가 충분히 높으면(≥0.75배) 2배를 택한다
  const combAtBpm = (bpm) => { const lag = (60 / bpm) * fps; let best = 0, bo = 0; for (let o = 0; o < lag; o += 0.5) { let sum = 0, n = 0; for (let x = o; x < frames - 1; x += lag) { sum += at(x); n++; } sum /= n; if (sum > best) { best = sum; bo = o; } } return { best, bo }; };
  if (tempo * 2 <= 160) {
    let d = { best: -1, bpm: 0, bo: 0 };
    for (let bpm = tempo * 2 - 1; bpm <= tempo * 2 + 1; bpm += 0.1) { const c = combAtBpm(bpm); if (c.best > d.best) d = { ...c, bpm }; }
    if (d.best >= 0.75 * combBest) { tempo = d.bpm; phase = d.bo; combBest = d.best; }
  }
  const lagF = (60 / tempo) * fps, stepF = lagF / 4, stepSec = 60 / tempo / 4;
  // 다운비트 휴리스틱: 킥이 많고 스네어가 적은 박을 마디 첫 박으로 본다 (확정 아님)
  const lowMax = Math.max(...flux.low, 1e-9);
  const lowAround = (t) => Math.max(flux.low[t - 1] ?? 0, flux.low[t] ?? 0, flux.low[t + 1] ?? 0) / lowMax;
  // 킥은 고주파 '클릭'도 만들어 중역 온셋으로도 잡힌다 -> 같은 프레임에 강한 저역 온셋(≥0.5)이 있으면 스네어가 아니라 킥으로 보고 제외
  // 킥/스네어 구분: 저역 온셋이 있는 프레임(≥0.25)=킥 후보, 중역 온셋은 저역이 강하지 않을 때(<0.5)만 스네어 후보. 겹치는 칸은 drumPatterns 에서 횟수로 정리
  const peaksBy = { low: pickPeaks(breadth.low, 0.4).filter((t) => lowAround(t) >= 0.25), mid: pickPeaks(breadth.mid, 0.4).filter((t) => lowAround(t) < 0.5), high: pickPeaks(flux.high, 0.15) };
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
  const bassSig = lowpass(stems?.bass ?? pcm, 250, sr), leadSig = highpass(pcm, 300, sr); // quality: 베이스 stem 에서 베이스 추적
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
  let lead, lead2 = null, leadRaw = null, labels = { lead: '리드' }, leadSource = 'dsp-fast';
  if (stems) { // 고품질: 보컬 stem / other(반주) stem 각각에서 멜로디 추적
    const pick = (name, v2opt) => {
      const bp = ctx.bp?.[name];
      if (bp?.length) return { notes: bpMelody(bp, centers, sr), src: 'basic-pitch' };
      return { notes: leadTrackV2(stems[name], sr, centers, v2opt).notes, src: 'dsp-v2' };
    };
    const v = pick('vocals', {}), o = pick('other', {});
    lead = v.notes; lead2 = o.notes; leadSource = `${v.src}/${o.src}`;
    labels = { lead: '보컬 멜로디', lead2: '반주 리드' };
  } else if (mode === 'sensitive') { // DSP V2 (실험): 지속성 min·median 제거, 음역 확대, Viterbi
    const r = leadTrackV2(pcm, sr, centers); lead = r.notes; leadRaw = r.raw; leadSource = 'dsp-v2';
  } else { // fast(기본): 기존 알고리즘 그대로
    lead = leadTrack(pcm, sr, centers, LEAD_MIN_CONF, rms * 0.15);
  }
  const voiced = (a) => a.filter((v) => v != null).length / a.length;
  const stable = (a) => { let same = 0, pairs = 0; for (let i = 1; i < a.length; i++) if (a[i] != null && a[i - 1] != null) { pairs++; if (a[i] === a[i - 1]) same++; } return pairs ? same / pairs : 0; };
  const voicedFrac = Math.max(voiced(bass), voiced(leadYin)), stability = Math.max(stable(bass), stable(leadYin));
  const metrics = { bpm: Math.round(tempo * 10) / 10, beatStrength, flatness, voicedFrac, stability, bars };

  // ---- 음악 판별 ----
  if (!ctx.skipGate && flatness > 0.35 && voicedFrac < 0.2) return { ...base, metrics, isMusic: false, reason: 'noise_like' };
  if (!ctx.skipGate && !(beatStrength >= 0.4 || (beatStrength >= 0.2 && stability >= 0.3) || (voicedFrac >= 0.3 && stability >= 0.4))) return { ...base, metrics, isMusic: false, reason: 'no_rhythmic_or_tonal_structure' };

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
  const analysis = { tempo, bars, phaseSec: (phase * HOP) / sr, barSec: 16 * stepSec, bass, lead, lead2, labels, hits };
  const code = buildCode(analysis);
  if (!code) return { ...base, metrics, isMusic: false, reason: 'nothing_to_transcribe' };
  return { ...base, metrics, isMusic: true, code, analysis, tracks: { drums: drumPatterns(analysis, 0, bars), bass, lead, lead2, leadRaw }, leadSource, mode: stems ? 'quality' : mode };
}

/** 선택한 마디 구간의 드럼 합의 패턴 (마디 내 16스텝). 스네어가 있는 스텝에서는 킥을 뺀다(스네어 저역 오검출 방지). */
export function drumPatterns(a, fromBar, nBars) {
  const out = {};
  const need = Math.max(1, Math.ceil(0.4 * nBars));
  const count = (v, st) => { let c = 0; for (let b = fromBar; b < fromBar + nBars; b++) c += a.hits[v][b * 16 + st] ? 1 : 0; return c; };
  for (const v of ['bd', 'sd', 'hh']) {
    const pat = [];
    for (let st = 0; st < 16; st++) pat.push(count(v, st) >= need ? v : '~');
    if (pat.some((x) => x !== '~')) out[v] = pat;
  }
  // 킥과 스네어가 같은 칸에 함께 잡히면(스네어 저역 성분/킥 클릭 오검출 가능) 더 자주 잡힌 쪽만 남긴다 — 킥이 4박 전부인 곡에서 킥 줄이 통째로 사라지지 않게
  if (out.sd && out.bd) for (let st = 0; st < 16; st++) {
    if (out.sd[st] === '~' || out.bd[st] === '~') continue;
    if (count('sd', st) >= 0.6 * count('bd', st)) out.bd[st] = '~'; else out.sd[st] = '~'; // 스네어가 킥의 60% 이상이면 스네어(스네어 저역 성분이 킥으로 새는 경우가 흔함), 킥이 압도적이면 킥(4박 킥 곡)
  }
  for (const v of ['bd', 'sd']) if (out[v] && out[v].every((x) => x === '~')) delete out[v];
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
  const L = a.labels || { lead: '리드' };
  if (voicedIn(a.lead) >= 0.1) lines.push(`// ── ${L.lead} ──`, `$: note("${seq(a.lead)}").s("triangle").gain(0.5)`);
  if (a.lead2 && voicedIn(a.lead2) >= 0.1) lines.push(`// ── ${L.lead2} ──`, `$: note("${seq(a.lead2)}").s("square").lpf(1800).gain(0.3)`);
  return lines.some((l) => l.startsWith('$:')) ? lines.join('\n') : null;
}
