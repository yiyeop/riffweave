import http from 'node:http';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { validateSegment, FREE_MAX_SECONDS, DAILY_FREE_CONVERSIONS } from '../shared/segment.js';
import { validateStrudelCode } from '../shared/safe-code.js';
import { createQuota } from './quota.js';
import { createLocalConverter, MODES } from './converter.js';
import { STEMS, sha256Buf } from './ml.js';
import { LIMITS, HelperError } from './media.js';
import { toWav } from './wav.js';
import { buildCode, MAX_CODE_BARS } from '../analysis/analyze.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const STATIC_ROOTS = [['/shared/', path.join(ROOT, 'src/shared')], ['/', path.join(ROOT, 'public')]];
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.wav': 'audio/wav' };
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const UUID_RE = /^[0-9a-f-]{36}$/;
// 변환 단계 라벨 (서버가 실제로 수행하는 순서). 화면은 /api/progress 로 이 진행 상황을 그대로 보여준다.
const STEP_LABELS = {
  receive: '파일 수신', prepare: '오디오 확인 (길이·형식)', meta: '영상 정보 확인 (제목·길이)',
  download: '오디오 내려받기 (yt-dlp)', decode: '선택 구간만 잘라 모노 22.05kHz 로 변환 (ffmpeg)',
  spectrum: '스펙트럼 분석 (저·중·고 대역의 변화량)', tempo: '템포·박 위치 추정 (70~160 BPM)',
  pitch: '베이스·리드 음높이 추적 (YIN)', drums: '드럼 타격 위치 추출 (킥·스네어·하이햇)',
  separate: '음원 분리 (Demucs htdemucs 4-stem — 시간이 걸립니다)', notes: '보컬·반주 멜로디 노트 추출 (Basic Pitch)',
  code: 'Strudel 코드 생성 · 허용 문법 검증', save: '결과·변환 오디오 저장',
};
const TAIL = ['spectrum', 'tempo', 'pitch', 'drums', 'code', 'save'];
const HEAD = { url: ['meta', 'download', 'decode'], upload: ['receive', 'prepare', 'decode'], demo: ['prepare', 'decode'] };
const planFor = (kind, mode) => [...HEAD[kind], ...(mode === 'quality' ? ['separate', 'notes'] : []), ...TAIL];
// 결과 구분용 분석기 버전 (모드·버전·입력/stem 해시와 함께 저장)
const ANALYZER_VERSION = { fast: 'dsp-lite/fast-1', sensitive: 'dsp-v2/1', quality: 'quality/1 (htdemucs + basic-pitch|dsp-v2)' };
const TRACKS_QUALITY = [{ id: 'drums', label: '드럼', stem: 'drums' }, { id: 'bass', label: '베이스', stem: 'bass' }, { id: 'lead', label: '보컬 멜로디', stem: 'vocals' }, { id: 'lead2', label: '반주 리드', stem: 'other' }];
const ID_RE = /^[A-Za-z0-9_-]{11}$/;
const HELPER_STATUS = { quality_unavailable: 409, separation_failed: 502, notes_failed: 502, youtube_blocked: 502, youtube_login_required: 502, video_unavailable: 404, file_too_large: 413, helper_missing: 503, helper_timeout: 504, helper_failed: 502 };

class HttpError extends Error { constructor(status, code) { super(code); this.status = status; this.code = code; } }

function readBody(req, maxBytes, timeoutMs = 30_000) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0, done = false;
    const fail = (e) => { if (done) return; done = true; clearTimeout(timer); req.removeAllListeners('data'); req.resume(); reject(e); }; // 나머지는 버리며 흘려보내 응답이 전달되게 함
    const timer = setTimeout(() => fail(new HttpError(408, 'request_timeout')), timeoutMs);
    req.on('data', (c) => { if (done) return; size += c.length; if (size > maxBytes) fail(new HttpError(413, 'payload_too_large')); else chunks.push(c); });
    req.on('end', () => { if (!done) { done = true; clearTimeout(timer); resolve(Buffer.concat(chunks)); } });
    req.on('error', () => fail(new HttpError(400, 'request_aborted')));
    req.on('aborted', () => fail(new HttpError(400, 'request_aborted')));
  });
}
async function readJson(req) {
  const b = await readBody(req, 100_000);
  try { const o = JSON.parse(b.toString('utf8') || '{}'); if (o === null || typeof o !== 'object' || Array.isArray(o)) throw 0; return o; }
  catch { throw new HttpError(400, 'bad_json'); }
}

export function createServer({ dataDir = path.join(ROOT, 'data'), maxSeconds = Math.min(120, Number(process.env.RIFFWEAVE_MAX_SECONDS) || FREE_MAX_SECONDS), converter = createLocalConverter({ maxSeconds }), now, dailyLimit = Number(process.env.DAILY_FREE_LIMIT) || DAILY_FREE_CONVERSIONS, demoCountsQuota = false, demoFile = path.join(ROOT, 'public/samples/demo.wav'), quota: quotaOverride = null } = {}) {
  const quota = quotaOverride ?? createQuota({ file: path.join(dataDir, 'quota.json'), limit: dailyLimit, now }); // quota 주입: 오류 주입 테스트용
  const resultsFile = path.join(dataDir, 'results.json');
  const audioDir = path.join(dataDir, 'audio');
  const stemsDir = path.join(dataDir, 'stems');
  let chain = Promise.resolve();
  const withResults = (fn) => { const r = chain.then(async () => {
    let all; try { all = JSON.parse(await fs.readFile(resultsFile, 'utf8')); } catch { all = []; }
    const out = await fn(all);
    await fs.mkdir(dataDir, { recursive: true });
    const tmp = `${resultsFile}.${process.pid}.tmp`; // 임시 파일에 쓴 뒤 이름 변경: 쓰는 도중 실패해도 기존 results.json 이 깨지지 않는다
    try { await fs.writeFile(tmp, JSON.stringify(all)); await fs.rename(tmp, resultsFile); } catch (e) { await fs.rm(tmp, { force: true }); throw e; }
    return out;
  }); chain = r.catch(() => {}); return r; };

  // 진행 상황 저장소 (메모리, 소유자만 조회)
  const jobs = new Map();
  const jobCreate = (id, cid, kind, mode = 'fast') => {
    if (typeof id !== 'string' || !UUID_RE.test(id)) return null;
    for (const [k, j] of jobs) if (Date.now() - j.at > 300_000) jobs.delete(k);
    if (jobs.size > 100) return null;
    const j = { cid, at: Date.now(), done: false, error: null, steps: planFor(kind, mode).map((k) => ({ id: k, label: STEP_LABELS[k], state: 'pending', ms: null })) };
    jobs.set(id, j); return j;
  };
  const jobStep = (j, id) => {
    if (!j) return;
    const now = Date.now();
    for (const s of j.steps) if (s.state === 'active') { s.state = 'done'; s.ms = now - s.t0; }
    const s = j.steps.find((x) => x.id === id);
    if (s) { s.state = 'active'; s.t0 = now; }
  };
  const jobEnd = (j, error = null) => {
    if (!j || j.done) return;
    const now = Date.now();
    for (const s of j.steps) if (s.state === 'active') { s.state = error ? 'error' : 'done'; s.ms = now - s.t0; }
    j.done = true; j.error = error;
  };

  let busy = 0; const MAX_CONCURRENT = 1; // 동시 변환 작업 수 제한
  const metaCache = new Map();

  const send = (res, code, body, headers = {}) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers }); res.end(JSON.stringify(body)); };
  const clientId = (req, res) => {
    const m = /(?:^|; )sid=([a-f0-9]{32})/.exec(req.headers.cookie || '');
    if (m) return m[1];
    const id = crypto.randomBytes(16).toString('hex');
    res.setHeader('set-cookie', `sid=${id}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000`);
    return id;
  };
  // 공개/응답용: 소유자와 원시 분석 배열은 숨기고, 루프 선택에 필요한 요약(loopInfo)만 노출
  // 버퍼 응답: Content-Length + Accept-Ranges + Range(206). <audio> 가 총 길이를 알 수 있도록 한다.
  const sendBuffer = (req, res, buf, headers) => {
    const h = { ...headers, 'accept-ranges': 'bytes' };
    const rg = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (rg && (rg[1] || rg[2])) {
      const start = rg[1] ? Number(rg[1]) : Math.max(0, buf.length - Number(rg[2]));
      const end = rg[1] && rg[2] ? Math.min(Number(rg[2]), buf.length - 1) : buf.length - 1;
      if (start > end || start >= buf.length) { res.writeHead(416, { 'content-range': `bytes */${buf.length}` }); return res.end(); }
      res.writeHead(206, { ...h, 'content-range': `bytes ${start}-${end}/${buf.length}`, 'content-length': end - start + 1 });
      return res.end(buf.subarray(start, end + 1));
    }
    res.writeHead(200, { ...h, 'content-length': buf.length });
    return res.end(buf);
  };
  // 데모 오디오 길이는 서버(ffprobe)가 확정해서 알려준다 — 브라우저의 audio.duration(Infinity/NaN 가능)을 믿지 않는다.
  let demoDuration;
  const getDemoDuration = async () => {
    if (demoDuration === undefined) { try { demoDuration = (await converter.fileDuration(await fs.readFile(demoFile))) ?? null; } catch { demoDuration = null; } }
    return demoDuration;
  };
  const pub = ({ owner, analysis, ...r }) => ({ ...r, hasAudio: !!r.audioId, hasStems: !!r.stems, trackList: r.stems ? TRACKS_QUALITY : null, loopInfo: analysis ? { bars: analysis.bars, barSec: analysis.barSec, phaseSec: analysis.phaseSec, maxLoopBars: MAX_CODE_BARS } : null });

  async function getMeta(videoId) {
    const hit = metaCache.get(videoId);
    if (hit && Date.now() - hit.at < 600_000) return hit.meta;
    const meta = await converter.meta(videoId);
    if (meta) metaCache.set(videoId, { at: Date.now(), meta });
    return meta;
  }

  // 분석 모드 검증: 알 수 없는 값은 400, 고품질이 이 환경에서 불가하면 409(이유 포함) — 한도 차감 전에 거절
  async function checkMode(raw) {
    const mode = raw === undefined || raw === null || raw === '' ? 'fast' : raw;
    if (!MODES.includes(mode)) return { err: [400, { error: 'invalid_mode', modes: MODES }] };
    if (mode === 'quality') {
      const c = await converter.capabilities?.().catch((e) => ({ quality: { ok: false, reason: String(e.message) } }));
      if (!c?.quality?.ok) return { err: [409, { error: 'mode_unavailable', mode, reason: c?.quality?.reason || '고품질 모드를 사용할 수 없습니다', hint: '빠른 모드로 다시 시도하세요.' }] };
    }
    return { mode };
  }

  // 공통 변환 파이프라인: 구간검증 -> 슬롯 -> 쿼터 예약 -> 작업 -> 확정/반환 -> 저장
  async function pipeline(res, cid, { start, end, duration, source, videoId = null, title = null, countsQuota = true, work, job = null, mode = 'fast' }) {
    const seg = validateSegment({ start, end, duration, max: maxSeconds });
    if (!seg.ok) { jobEnd(job, 'invalid_segment'); return send(res, 422, { error: 'invalid_segment', details: seg.errors, duration }); }
    if (busy >= MAX_CONCURRENT) { jobEnd(job, 'server_busy'); return send(res, 503, { error: 'server_busy' }); }
    busy++;
    let token = null;
    const id = crypto.randomUUID(), stemDir = path.join(stemsDir, id); // 결과 id 를 먼저 정해 stem 저장 위치를 만든다
    try {
      if (countsQuota) {
        let q;
        try { q = await quota.reserve(cid); } catch (e) { console.error('quota.reserve failed', e); jobEnd(job, 'quota_unavailable'); return send(res, 500, { error: 'quota_unavailable', hint: '한도 저장소 오류로 변환을 시작하지 못했습니다(한도는 차감되지 않았습니다).' }); }
        if (!q.ok) { jobEnd(job, 'daily_limit_reached'); return send(res, 429, { error: 'daily_limit_reached', limit: q.limit }); }
        token = q.token;
      }
      let out;
      try { out = await work((sid) => jobStep(job, sid), { stemDir }); }
      catch (e) {
        if (token) await quota.release(token);
        await fs.rm(stemDir, { recursive: true, force: true }); // 실패 시 stem 정리
        jobEnd(job, e.code || 'conversion_failed');
        if (e instanceof HelperError) return send(res, HELPER_STATUS[e.code] || 502, { error: e.code, detail: e.detail, hint: e.code === 'helper_missing' ? 'yt-dlp/ffmpeg 설치 필요' : mode === 'quality' ? '빠른 모드로 다시 시도할 수 있습니다.' : '파일 업로드로 대체할 수 있습니다.' });
        return send(res, 502, { error: 'conversion_failed' });
      }
      if (!out.isMusic) { if (token) await quota.release(token); await fs.rm(stemDir, { recursive: true, force: true }); jobEnd(job); return send(res, 200, { isMusic: false, reason: out.reason, limits: out.limits, metrics: out.metrics }); }
      const v = validateStrudelCode(out.code);
      if (!v.ok) { if (token) await quota.release(token); await fs.rm(stemDir, { recursive: true, force: true }); jobEnd(job, 'converter_invalid_output'); return send(res, 502, { error: 'converter_invalid_output', details: v.errors }); }
      // ── 저장 단계(오디오 → 결과 → 한도 확정): 하나의 예약 토큰 기준으로 실패 시 전부 롤백 ──
      // 순서상 한도 확정(commit)이 마지막 실패 가능 지점이고 그 뒤에는 응답 전송뿐이라, commit 이후의 역보상 경로는 필요 없다.
      // commit 자체가 실패하면 토큰이 아직 열려 있으므로 같은 토큰으로 release 하면 한도가 복구된다.
      const audioPath = path.join(audioDir, `${id}.wav`);
      let recSaved = false, rec;
      try {
        const wavBuf = out.pcm ? toWav(out.pcm) : null;
        rec = { id, parentId: null, version: 1, source, videoId, title, start, end, code: v.code, owner: cid, shared: false, at: Date.now(), metrics: out.metrics, analysis: out.analysis ?? null, loop: null, audioId: out.pcm ? id : null,
          mode, analyzerVersion: ANALYZER_VERSION[mode], inputSha256: wavBuf ? sha256Buf(wavBuf) : null, stems: out.stems ?? null, provenance: out.provenance ?? null, leadSource: out.leadSource ?? (mode === 'sensitive' ? 'dsp-v2' : 'dsp-fast') };
        jobStep(job, 'save');
        if (wavBuf) { await fs.mkdir(audioDir, { recursive: true }); await fs.writeFile(audioPath, wavBuf); }
        await withResults((all) => all.push(rec)); recSaved = true;
        if (token) await quota.commit(token);
      } catch (e) {
        console.error('save stage failed', e);
        let restored = !token; // 한도를 쓰지 않는 요청(데모)은 복구할 것이 없다
        if (token) restored = await quota.release(token).then((r) => r !== false, () => false);
        await fs.rm(stemDir, { recursive: true, force: true }).catch(() => {});
        await fs.rm(audioPath, { force: true }).catch(() => {});
        if (recSaved) await withResults((all) => { const i = all.findIndex((x) => x.id === id); if (i >= 0) all.splice(i, 1); }).catch(() => {});
        jobEnd(job, 'save_failed');
        return send(res, 500, { error: 'save_failed', quotaRestored: restored, hint: restored ? '저장 중 오류로 결과를 만들지 못했습니다. 한도는 차감되지 않았습니다.' : '저장 중 오류가 났고 한도 복구도 확인하지 못했습니다. 서버 로그를 확인하세요.' });
      }
      jobEnd(job);
      return send(res, 200, { isMusic: true, result: pub(rec), limits: out.limits });
    } finally { busy--; }
  }

  async function route(req, res, url) {
    const cid = clientId(req, res);
    const p = url.pathname, M = req.method;
    if (M === 'GET' && p === '/api/config') {
      return send(res, 200, { maxSeconds, freeMaxSeconds: FREE_MAX_SECONDS, demoDuration: await getDemoDuration(), quota: await quota.status(cid), analyzer: 'dsp-lite',
        modes: { url: 'local-helper(yt-dlp+ffmpeg)', upload: true, demo: true },
        analysisModes: { fast: { ok: true }, sensitive: { ok: true }, ...(await converter.capabilities?.().then((c) => ({ quality: c.quality })).catch((e) => ({ quality: { ok: false, reason: String(e.message) } })) ?? { quality: { ok: false, reason: '변환기가 고품질 모드를 지원하지 않습니다' } }) }, maxUploadBytes: LIMITS.maxUploadBytes, demoCountsQuota,
        notes: ['쿠키 기반 로컬 식별: 우회 가능(개발용)'] });
    }
    if (M === 'GET' && p === '/api/meta') {
      const id = url.searchParams.get('videoId');
      if (!ID_RE.test(id || '')) throw new HttpError(400, 'invalid_video_id');
      try { const meta = await getMeta(id); return meta ? send(res, 200, meta) : send(res, 404, { error: 'video_not_found' }); }
      catch (e) { if (e instanceof HelperError) return send(res, HELPER_STATUS[e.code] || 502, { error: e.code, detail: e.detail }); throw e; }
    }
    const pm = M === 'GET' && /^\/api\/progress\/([0-9a-f-]{36})$/.exec(p);
    if (pm) {
      const j = jobs.get(pm[1]);
      if (!j || j.cid !== cid) throw new HttpError(404, 'not_found');
      return send(res, 200, { done: j.done, error: j.error, steps: j.steps.map(({ id, label, state, ms }) => ({ id, label, state, ms })) });
    }
    if (M === 'POST' && p === '/api/convert/url') {
      const { videoId, start, end, jobId, mode: modeRaw } = await readJson(req);
      const mc = await checkMode(modeRaw); if (mc.err) return send(res, ...mc.err);
      const job = jobCreate(jobId, cid, 'url', mc.mode);
      if (!ID_RE.test(videoId || '')) throw new HttpError(400, 'invalid_video_id');
      const basic = validateSegment({ start, end, max: maxSeconds });
      if (!basic.ok) return send(res, 422, { error: 'invalid_segment', details: basic.errors });
      let meta;
      jobStep(job, 'meta');
      try { meta = await getMeta(videoId); }
      catch (e) { jobEnd(job, e.code || 'meta_failed'); if (e instanceof HelperError) return send(res, HELPER_STATUS[e.code] || 502, { error: e.code, detail: e.detail, hint: '파일 업로드로 대체할 수 있습니다.' }); throw e; }
      if (!meta) { jobEnd(job, 'video_not_found'); return send(res, 404, { error: 'video_not_found' }); }
      return pipeline(res, cid, { start, end, duration: meta.duration, source: 'url', videoId, title: meta.title, job, mode: mc.mode, work: (onStep, x) => converter.fromUrl({ videoId, start, end, onStep, mode: mc.mode, stemDir: x.stemDir }) });
    }
    if (M === 'POST' && p === '/api/convert/upload') {
      const start = Number(url.searchParams.get('start')), end = Number(url.searchParams.get('end'));
      const basic = validateSegment({ start, end, max: maxSeconds });
      if (!basic.ok) return send(res, 422, { error: 'invalid_segment', details: basic.errors });
      const mc = await checkMode(url.searchParams.get('mode')); if (mc.err) return send(res, ...mc.err);
      const job = jobCreate(url.searchParams.get('job'), cid, 'upload', mc.mode);
      jobStep(job, 'receive');
      let bytes;
      try { bytes = await readBody(req, LIMITS.maxUploadBytes, 60_000); } catch (e) { jobEnd(job, e.code || 'upload_failed'); throw e; }
      if (!bytes.length) { jobEnd(job, 'empty_upload'); throw new HttpError(400, 'empty_upload'); }
      jobStep(job, 'prepare');
      let duration;
      try { duration = await converter.fileDuration(bytes); } catch (e) { jobEnd(job, 'unreadable_audio'); if (e instanceof HelperError) return send(res, HELPER_STATUS[e.code] || 415, { error: e.code === 'helper_failed' ? 'unreadable_audio' : e.code }); throw e; }
      if (!duration) { jobEnd(job, 'unreadable_audio'); return send(res, 415, { error: 'unreadable_audio' }); }
      return pipeline(res, cid, { start, end, duration, source: 'upload', job, mode: mc.mode, work: (onStep, x) => converter.fromFile({ bytes, start, end, onStep, mode: mc.mode, stemDir: x.stemDir }) });
    }
    if (M === 'POST' && p === '/api/convert/demo') {
      const { start, end, jobId, mode: modeRaw } = await readJson(req);
      const mc = await checkMode(modeRaw); if (mc.err) return send(res, ...mc.err);
      const job = jobCreate(jobId, cid, 'demo', mc.mode);
      jobStep(job, 'prepare');
      const bytes = await fs.readFile(demoFile);
      const duration = await converter.fileDuration(bytes);
      return pipeline(res, cid, { start, end, duration, source: 'demo', countsQuota: demoCountsQuota, job, mode: mc.mode, work: (onStep, x) => converter.fromFile({ bytes, start, end, onStep, mode: mc.mode, stemDir: x.stemDir }) });
    }
    if (M === 'POST' && p === '/api/results/save') { // 수정본을 새 버전으로 저장
      const { id, code } = await readJson(req);
      if (typeof id !== 'string' || typeof code !== 'string') throw new HttpError(400, 'bad_request');
      const v = validateStrudelCode(code);
      if (!v.ok) return send(res, 422, { error: 'invalid_code', details: v.errors });
      const rec = await withResults((all) => {
        const parent = all.find((x) => x.id === id && x.owner === cid);
        if (!parent) return null;
        const root = parent.parentId ?? parent.id;
        const maxV = Math.max(...all.filter((x) => x.id === root || x.parentId === root).map((x) => x.version));
        const r = { ...parent, id: crypto.randomUUID(), parentId: parent.parentId ?? parent.id, version: maxV + 1, code: v.code, shared: false, at: Date.now() };
        all.push(r); return r;
      });
      return rec ? send(res, 200, { result: pub(rec) }) : send(res, 404, { error: 'not_found' });
    }
    if (M === 'POST' && p === '/api/results/loop') { // 변환된 구간 안에서 루프로 쓸 마디만 골라 새 버전으로 저장 (재분석·한도 차감 없음)
      const { id, fromBar, bars } = await readJson(req);
      if (typeof id !== 'string' || !Number.isInteger(fromBar) || !Number.isInteger(bars)) throw new HttpError(400, 'bad_request');
      const res2 = await withResults((all) => {
        const parent = all.find((x) => x.id === id && x.owner === cid);
        if (!parent) return { status: 404, error: 'not_found' };
        const a = parent.analysis;
        if (!a) return { status: 422, error: 'no_analysis' };
        if (fromBar < 0 || bars < 1 || bars > MAX_CODE_BARS || fromBar + bars > a.bars) return { status: 422, error: 'invalid_loop_range', bars: a.bars, maxLoopBars: MAX_CODE_BARS };
        const raw = buildCode(a, { fromBar, bars });
        const v = raw && validateStrudelCode(raw);
        if (!v?.ok) return { status: 422, error: 'loop_empty' };
        const root = parent.parentId ?? parent.id;
        const maxV = Math.max(...all.filter((x) => x.id === root || x.parentId === root).map((x) => x.version));
        const r = { ...parent, id: crypto.randomUUID(), parentId: root, version: maxV + 1, code: v.code, loop: { fromBar, bars }, shared: false, at: Date.now() };
        all.push(r); return { rec: r };
      });
      return res2.rec ? send(res, 200, { result: pub(res2.rec) }) : send(res, res2.status, { error: res2.error, bars: res2.bars, maxLoopBars: res2.maxLoopBars });
    }
    if (M === 'POST' && p === '/api/share') {
      const { id, shared } = await readJson(req);
      if (typeof id !== 'string' || typeof shared !== 'boolean') throw new HttpError(400, 'bad_request');
      const ok = await withResults((all) => { const r = all.find((x) => x.id === id && x.owner === cid); if (r) r.shared = shared; return !!r; });
      return ok ? send(res, 200, { ok: true }) : send(res, 404, { error: 'not_found' });
    }
    if (M === 'GET' && p === '/api/public') {
      const v = url.searchParams.get('videoId'), src = url.searchParams.get('source');
      const all = await withResults((a) => a.slice());
      const match = v ? (r) => r.videoId === v : src === 'demo' ? (r) => r.source === 'demo' : () => false;
      return send(res, 200, { results: all.filter((r) => r.shared && match(r)).map(pub) });
    }
    const sm = M === 'GET' && /^\/api\/stem\/([0-9a-f-]{36})\/(vocals|drums|bass|other)\.wav$/.exec(p);
    if (sm) { // 분리된 stem 미리듣기: 결과 소유자만 (공개/공유 대상 아님), Range 지원
      const all = await withResults((a) => a.slice());
      if (!all.some((x) => x.audioId === sm[1] && x.owner === cid && x.stems)) throw new HttpError(404, 'not_found');
      let buf; try { buf = await fs.readFile(path.join(stemsDir, sm[1], `${sm[2]}.wav`)); } catch { throw new HttpError(404, 'not_found'); }
      return sendBuffer(req, res, buf, { 'content-type': 'audio/wav', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    }
    const am = M === 'GET' && /^\/api\/audio\/([0-9a-f-]{36})\.wav$/.exec(p);
    if (am) { // 분석기가 들은 오디오: 결과 소유자만 (공유/공개 대상 아님)
      const all = await withResults((a) => a.slice());
      if (!all.some((x) => x.audioId === am[1] && x.owner === cid)) throw new HttpError(404, 'not_found');
      let buf; try { buf = await fs.readFile(path.join(audioDir, `${am[1]}.wav`)); } catch { throw new HttpError(404, 'not_found'); }
      return sendBuffer(req, res, buf, { 'content-type': 'audio/wav', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    }
    if (M === 'GET' && p === '/api/mine') {
      const all = await withResults((a) => a.slice());
      return send(res, 200, { results: all.filter((r) => r.owner === cid).map(pub) });
    }
    if (M === 'GET' && !p.startsWith('/api/')) return serveStatic(req, res, p);
    throw new HttpError(404, 'not_found');
  }

  async function serveStatic(req, res, pathname) {
    let rel; try { rel = decodeURIComponent(pathname); } catch { throw new HttpError(400, 'bad_path'); }
    if (rel.includes('\0')) throw new HttpError(400, 'bad_path');
    if (rel === '/') rel = '/index.html';
    for (const [prefix, dir] of STATIC_ROOTS) {
      if (!rel.startsWith(prefix)) continue;
      const file = path.resolve(dir, '.' + path.sep + rel.slice(prefix.length));
      const r = path.relative(dir, file);
      if (!r || r.startsWith('..') || path.isAbsolute(r)) continue;
      const ext = path.extname(file);
      if (!MIME[ext]) continue;
      let buf; try { buf = await fs.readFile(file); } catch { continue; }
      const headers = { 'content-type': MIME[ext], 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' };
      if (prefix === '/shared/') headers['access-control-allow-origin'] = '*'; // 격리 iframe(opaque origin)의 모듈 로드용, 읽기 전용 정적 파일
      if (file.endsWith('player.html')) headers['content-security-policy'] = "sandbox allow-scripts";
      return sendBuffer(req, res, buf, headers);
    }
    throw new HttpError(404, 'not_found');
  }

  async function handler(req, res) {
    try {
      const host = req.headers.host || '';
      if (!LOCAL_HOSTS.has(host.replace(/:\d+$/, ''))) throw new HttpError(403, 'bad_host'); // DNS rebinding 방어
      if (req.method === 'POST') {
        if (req.headers.origin !== `http://${host}`) throw new HttpError(403, 'bad_origin'); // CSRF 방어
      }
      await route(req, res, new URL(req.url, `http://${host}`));
    } catch (e) {
      if (res.headersSent) return;
      if (e instanceof HttpError) return send(res, e.status, { error: e.code }, e.status === 413 || e.status === 408 ? { connection: 'close' } : {});
      console.error(e); send(res, 500, { error: 'internal' });
    }
  }
  return http.createServer(handler);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 4173);
  if (process.env.RIFFWEAVE_RESET_ON_START === '1') { // 개발 모드: 시작할 때마다 저장 결과·일일 한도 기록을 지운다
    const dir = path.join(ROOT, 'data');
    for (const f of ['quota.json', 'results.json']) await fs.rm(path.join(dir, f), { force: true });
    for (const d of ['audio', 'stems']) await fs.rm(path.join(dir, d), { recursive: true, force: true });
    console.log('data reset (quota.json, results.json, audio/, stems/)');
  }
  createServer().listen(port, '127.0.0.1', () => console.log(`riffweave http://127.0.0.1:${port}`));
}
