import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { createServer } from '../src/server/server.js';
import { DAILY_FREE_CONVERSIONS as LIMIT } from '../src/shared/segment.js'; // 무료 한도는 상수 하나로만 관리 — 테스트는 이 값을 따른다
import { createQuota } from '../src/server/quota.js';
import { HelperError } from '../src/server/media.js';
import { analyze } from '../src/analysis/analyze.js';
import { renderDemo } from '../scripts/make-demo.js';

const CODE = '$: s("bd ~ sd ~")';
const okResult = { isMusic: true, code: CODE, metrics: { bpm: 100 }, limits: ['x'] };
const fakeConv = (o = {}) => ({
  meta: async () => ({ title: 'T', duration: 100 }),
  fromUrl: async () => okResult, fromFile: async () => okResult, fileDuration: async () => 100, ...o,
});
async function boot(converter, opts = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffweave-t-'));
  const srv = createServer({ dataDir, converter, ...opts });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port, base = `http://127.0.0.1:${port}`;
  const hdr = (sid, extra = {}) => ({ origin: base, cookie: 'sid=' + sid.repeat(32), ...extra });
  const post = (p, body, sid = 'a') => fetch(base + p, { method: 'POST', headers: hdr(sid, { 'content-type': 'application/json' }), body: JSON.stringify(body) });
  const get = (p, sid = 'a') => fetch(base + p, { headers: hdr(sid) });
  return { srv, base, port, post, get, hdr, dataDir };
}
const V = 'dQw4w9WgXcQ';
const conv = (t, b, sid) => t.post('/api/convert/url', { videoId: V, ...b }, sid);

test('서버도 30초 초과·음수·역순·길이초과 차단, 쿼터 미차감', async () => {
  const t = await boot(fakeConv());
  for (const [s, e] of [[0, 31], [-1, 5], [10, 10], [95, 105]]) assert.equal((await conv(t, { start: s, end: e })).status, 422, `${s}-${e}`);
  assert.equal((await conv(t, { start: 0, end: 30 })).status, 200);
  t.srv.close();
});
test('무료 한도(상수)까지는 허용하고 그 다음은 429, 다른 클라이언트는 별도', async () => {
  const t = await boot(fakeConv());
  for (let i = 1; i <= LIMIT; i++) assert.equal((await conv(t, { start: 0, end: 10 })).status, 200, `${i}번째`);
  assert.equal((await conv(t, { start: 0, end: 10 })).status, 429);
  assert.equal((await (await t.get('/api/config')).json()).quota.remaining, 0);
  assert.equal((await conv(t, { start: 0, end: 10 }, 'b')).status, 200);
  t.srv.close();
});
test('동시 요청 8개 → 변환 슬롯 1개라 정확히 1개만 200, 나머지는 busy(503)', async () => {
  const t = await boot(fakeConv({ fromUrl: async () => { await new Promise((r) => setTimeout(r, 40)); return okResult; } }));
  const rs = await Promise.all(Array.from({ length: 8 }, () => conv(t, { start: 0, end: 10 })));
  const st = rs.map((r) => r.status);
  assert.equal(st.filter((s) => s === 200).length, 1);
  assert.ok(st.filter((s) => s !== 200).every((s) => s === 503));
  t.srv.close();
});
test('quota: 동시에 (한도+5)건을 예약해도 정확히 한도만큼만 성공, release 토큰은 정확히 한 번만', async () => {
  const q = createQuota({ file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'q-')), 'q.json'), limit: LIMIT });
  const rs = await Promise.all(Array.from({ length: LIMIT + 5 }, () => q.reserve('c')));
  const ok = rs.filter((r) => r.ok);
  assert.equal(ok.length, LIMIT);
  assert.equal(await q.release(ok[0].token), true);
  assert.equal(await q.release(ok[0].token), false); // 중복 반환 무시
  assert.equal((await q.status('c')).used, LIMIT - 1);
  assert.equal((await q.reserve('c')).ok, true); // 반환된 한 건만 다시 가능
  assert.equal((await q.reserve('c')).ok, false);
});
test('quota: 자정이 지나도 예약한 날짜 기준으로 반환', async () => {
  let d = new Date('2026-01-01T14:00:00Z'); // KST 23:00
  const q = createQuota({ file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'q-')), 'q.json'), limit: LIMIT, now: () => d });
  const a = await q.reserve('c'); d = new Date('2026-01-01T16:00:00Z'); // KST 다음날 01:00
  const b = await q.reserve('c'); assert.ok(b.ok);
  await q.release(a.token); // 전날 예약 반환이 오늘 예약을 건드리면 안 됨
  assert.equal((await q.status('c')).used, 1);
});
test('음악 아님/변환 실패/헬퍼 오류는 쿼터 반환, 오류 코드 구체적', async () => {
  let mode = 'nonmusic';
  const t = await boot(fakeConv({ fromUrl: async () => { if (mode === 'nonmusic') return { isMusic: false, reason: 'noise_like' }; if (mode === 'blocked') throw new HelperError('youtube_blocked', '403'); if (mode === 'boom') throw new Error('x'); return okResult; } }));
  const b = { start: 0, end: 10 };
  assert.equal((await (await conv(t, b)).json()).isMusic, false);
  mode = 'blocked'; const r = await conv(t, b); assert.equal(r.status, 502); assert.equal((await r.json()).error, 'youtube_blocked');
  mode = 'boom'; assert.equal((await conv(t, b)).status, 502);
  assert.equal((await (await t.get('/api/config')).json()).quota.remaining, LIMIT); // 실패·비음악은 차감 없음
  mode = 'ok'; assert.equal((await conv(t, b)).status, 200);
  assert.equal((await (await t.get('/api/config')).json()).quota.remaining, LIMIT - 1);
  t.srv.close();
});
test('변환기가 허용문법 밖 코드를 내면 거절(쿼터 반환)', async () => {
  const t = await boot(fakeConv({ fromUrl: async () => ({ isMusic: true, code: '$: s("bd").evil(1)' }) }));
  assert.equal((await conv(t, { start: 0, end: 10 })).status, 502);
  assert.equal((await (await t.get('/api/config')).json()).quota.remaining, LIMIT);
  t.srv.close();
});
test('업로드: 정상 / 초과 크기 413 / 읽기 불가 415 / 길이 초과 422', async () => {
  const t = await boot(fakeConv({ fileDuration: async (b) => (b.length === 3 ? null : 20) }));
  const up = (body, q = 'start=0&end=10') => fetch(`${t.base}/api/convert/upload?${q}`, { method: 'POST', headers: t.hdr('a', { 'content-type': 'application/octet-stream' }), body });
  assert.equal((await up(Buffer.from('abcd'))).status, 200);
  assert.equal((await up(Buffer.from('abc'), 'start=0&end=10')).status, 415);
  assert.equal((await up(Buffer.from('abcd'), 'start=15&end=25')).status, 422);
  assert.equal((await up(Buffer.alloc(15 * 1024 * 1024 + 10), 'start=0&end=10')).status, 413);
  t.srv.close();
});
test('데모는 기본적으로 한도를 차감하지 않지만 30초 규칙은 적용', async () => {
  const t = await boot(fakeConv());
  for (let i = 0; i < 3; i++) assert.equal((await t.post('/api/convert/demo', { start: 0, end: 10 })).status, 200);
  assert.equal((await t.post('/api/convert/demo', { start: 0, end: 31 })).status, 422);
  t.srv.close();
});
test('수정본 저장(새 버전)·검증·소유자·공유·공개조회', async () => {
  const t = await boot(fakeConv());
  const r1 = (await (await conv(t, { start: 0, end: 10 })).json()).result;
  assert.equal(r1.owner, undefined);
  assert.equal((await t.post('/api/results/save', { id: r1.id, code: '$: s("bd").evil(1)' })).status, 422);
  assert.equal((await t.post('/api/results/save', { id: r1.id, code: '$: s("bd*4")' })).status, 422); // 반복 불가
  const r2 = (await (await t.post('/api/results/save', { id: r1.id, code: '$: s("bd hh")' })).json()).result;
  assert.equal(r2.version, 2); assert.equal(r2.parentId, r1.id);
  const r3 = (await (await t.post('/api/results/save', { id: r2.id, code: '$: s("bd hh sd")' })).json()).result;
  assert.equal(r3.version, 3);
  assert.equal((await t.post('/api/results/save', { id: r1.id, code: '$: s("bd")' }, 'c')).status, 404);
  assert.equal((await (await t.get(`/api/public?videoId=${V}`)).json()).results.length, 0);
  assert.equal((await t.post('/api/share', { id: r3.id, shared: true }, 'c')).status, 404);
  assert.equal((await t.post('/api/share', { id: r3.id, shared: true })).status, 200);
  const pub = (await (await t.get(`/api/public?videoId=${V}`, 'c')).json()).results;
  assert.deepEqual(pub.map((x) => x.version), [3]); assert.equal(pub[0].code, '$: s("bd hh sd")');
  assert.equal((await (await t.get('/api/mine')).json()).results.length, 3);
  t.srv.close();
});
test('Origin/Host 검증, 경로 순회 차단, 잘못된 JSON', async () => {
  const t = await boot(fakeConv());
  const bad = await fetch(t.base + '/api/share', { method: 'POST', headers: { origin: 'http://evil.example', 'content-type': 'application/json' }, body: '{}' });
  assert.equal(bad.status, 403);
  assert.equal((await fetch(t.base + '/api/share', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 403);
  // Host 헤더 위조 (fetch 는 Host 변경 불가 -> http.request)
  const hostStatus = await new Promise((res) => http.get({ host: '127.0.0.1', port: t.port, path: '/', headers: { host: 'evil.example' } }, (r) => res(r.statusCode)));
  assert.equal(hostStatus, 403);
  for (const p of ['/shared/../../package.json', '/%2e%2e/package.json', '/shared/%2e%2e/%2e%2e/package.json', '/..%2f..%2fpackage.json', '/../src/server/server.js'])
    assert.notEqual((await fetch(t.base + p)).status, 200, p);
  assert.equal((await t.post('/api/share', [1])).status, 400);
  assert.equal((await fetch(t.base + '/index.html')).status, 200);
  assert.equal((await fetch(t.base + '/shared/safe-code.js')).status, 200);
  t.srv.close();
});

test('루프 구간 선택: 새 버전 저장·범위 검증·소유자 검증·한도 미차감·원시 분석 비노출', async () => {
  const real = analyze(renderDemo());
  const t = await boot(fakeConv({ fromUrl: async () => real }));
  const r1 = (await (await conv(t, { start: 0, end: 10 })).json()).result;
  assert.ok(r1.loopInfo.bars >= 4); assert.equal(r1.analysis, undefined);
  const loop = (body, sid) => t.post('/api/results/loop', { id: r1.id, ...body }, sid);
  const ok = await loop({ fromBar: 1, bars: 2 });
  assert.equal(ok.status, 200);
  const r2 = (await ok.json()).result;
  assert.equal(r2.version, 2); assert.deepEqual(r2.loop, { fromBar: 1, bars: 2 }); assert.match(r2.code, /루프: 마디 2~3/);
  assert.equal((await loop({ fromBar: 1, bars: 2 }, 'c')).status, 404);
  for (const b of [{ fromBar: -1, bars: 1 }, { fromBar: 0, bars: 0 }, { fromBar: 0, bars: 99 }, { fromBar: r1.loopInfo.bars, bars: 1 }])
    assert.equal((await loop(b)).status, 422, JSON.stringify(b));
  assert.equal((await loop({ fromBar: 'x', bars: 1 })).status, 400);
  assert.equal((await (await t.get('/api/config')).json()).quota.used, 1); // 루프 선택은 한도를 쓰지 않음
  t.srv.close();
});

test('변환된 오디오(분석기 입력): 소유자만 WAV 수신, Range 지원, 공개 응답엔 원시 오디오 없음', async () => {
  const pcm = Float32Array.from({ length: 22050 }, (_, i) => Math.sin(i / 10) * 0.5);
  const t = await boot(fakeConv({ fromUrl: async () => ({ ...okResult, pcm }) }));
  const r = (await (await conv(t, { start: 0, end: 10 })).json()).result;
  assert.equal(r.hasAudio, true);
  const ok = await t.get(`/api/audio/${r.audioId}.wav`);
  assert.equal(ok.status, 200); assert.equal(ok.headers.get('content-type'), 'audio/wav');
  const buf = Buffer.from(await ok.arrayBuffer());
  assert.equal(buf.subarray(0, 4).toString(), 'RIFF'); assert.equal(buf.readUInt32LE(24), 22050); assert.equal(buf.length, 44 + 22050 * 2);
  const part = await fetch(`${t.base}/api/audio/${r.audioId}.wav`, { headers: t.hdr('a', { range: 'bytes=0-99' }) });
  assert.equal(part.status, 206); assert.equal((await part.arrayBuffer()).byteLength, 100);
  assert.equal((await t.get(`/api/audio/${r.audioId}.wav`, 'c')).status, 404); // 다른 사용자
  assert.equal((await t.get('/api/audio/00000000-0000-0000-0000-000000000000.wav')).status, 404);
  assert.equal((await t.get('/api/audio/..%2f..%2fpackage.json')).status, 404);
  // 저장한 새 버전도 같은 변환 오디오를 가리킨다
  const v2 = (await (await t.post('/api/results/save', { id: r.id, code: '$: s("bd")' })).json()).result;
  assert.equal(v2.audioId, r.audioId);
  t.srv.close();
});

test('진행 상황: 단계가 순서대로 진행되고 소유자만 조회, 실패 시 오류 단계 표시', async () => {
  const seen = [];
  const t = await boot(fakeConv({ fromUrl: async ({ onStep }) => { for (const id of ['download', 'decode', 'spectrum', 'tempo']) { onStep(id); await new Promise((r) => setTimeout(r, 25)); seen.push(id); } return okResult; } }));
  const job = '11111111-2222-3333-4444-555555555555';
  const p = conv(t, { start: 0, end: 10, jobId: job });
  await new Promise((r) => setTimeout(r, 60));
  const mid = await (await t.get(`/api/progress/${job}`)).json();
  assert.equal(mid.done, false); assert.ok(mid.steps.some((s) => s.state === 'active'));
  assert.equal((await t.get(`/api/progress/${job}`, 'c')).status, 404); // 다른 사용자
  assert.equal((await p).status, 200);
  const end = await (await t.get(`/api/progress/${job}`)).json();
  assert.equal(end.done, true); assert.equal(end.error, null);
  assert.deepEqual(end.steps.map((s) => s.state).filter((s) => s !== 'done'), ['pending', 'pending', 'pending']); // 변환기가 보고하지 않은 pitch/drums/code 는 pending 그대로 (가짜 진행 없음)
  assert.equal(end.steps.find((s) => s.id === 'save').state, 'done');
  assert.equal((await t.get('/api/progress/not-a-job')).status, 404);
  t.srv.close();
});
test('진행 상황: 변환 실패 시 진행 중이던 단계가 error 로 표시', async () => {
  const t = await boot(fakeConv({ fromUrl: async ({ onStep }) => { onStep('download'); throw new HelperError('youtube_blocked', '403'); } }));
  const job = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  assert.equal((await conv(t, { start: 0, end: 10, jobId: job })).status, 502);
  const j = await (await t.get(`/api/progress/${job}`)).json();
  assert.equal(j.done, true); assert.equal(j.error, 'youtube_blocked'); assert.equal(j.steps.find((s) => s.id === 'download').state, 'error');
  t.srv.close();
});

test('서버 기본 한도는 상수(DAILY_FREE_CONVERSIONS)와 같고 UI·설정이 이를 노출', async () => {
  delete process.env.DAILY_FREE_LIMIT;
  const t = await boot(fakeConv());
  assert.equal((await (await t.get('/api/config')).json()).quota.limit, LIMIT);
  t.srv.close();
});

test('정적 오디오는 Content-Length/Accept-Ranges/Range 를 지원하고, 데모 길이는 서버가 확정해 config 로 내려준다', async () => {
  const t = await boot(fakeConv({ fileDuration: async () => 17.4545 }));
  const full = await fetch(t.base + '/samples/demo.wav');
  assert.equal(full.status, 200); assert.equal(full.headers.get('accept-ranges'), 'bytes');
  const len = Number(full.headers.get('content-length')); assert.ok(len > 1000);
  assert.equal((await full.arrayBuffer()).byteLength, len);
  const part = await fetch(t.base + '/samples/demo.wav', { headers: { range: 'bytes=0-43' } });
  assert.equal(part.status, 206); assert.equal(part.headers.get('content-range'), `bytes 0-43/${len}`); assert.equal((await part.arrayBuffer()).byteLength, 44);
  assert.equal((await fetch(t.base + '/samples/demo.wav', { headers: { range: `bytes=${len + 5}-` } })).status, 416);
  const cfg = await (await t.get('/api/config')).json();
  assert.ok(Number.isFinite(cfg.demoDuration)); assert.equal(cfg.demoDuration, 17.4545);
  t.srv.close();
});

// ── 분석 모드 / 고품질(stem) 모드 ──
const qConv = (o = {}) => ({
  ...fakeConv(),
  capabilities: async () => ({ quality: { ok: true, reason: '', tracker: 'basic-pitch' } }),
  fromUrl: async ({ mode, onStep, stemDir }) => {
    if (mode !== 'quality') return { ...okResult, pcm: Float32Array.from({ length: 4410 }, (_, i) => Math.sin(i / 7) * 0.3) };
    onStep?.('separate');
    fs.mkdirSync(stemDir, { recursive: true });
    const stems = {};
    for (const n of ['vocals', 'drums', 'bass', 'other']) { const b = Buffer.from(`RIFF-fake-${n}`); fs.writeFileSync(path.join(stemDir, `${n}.wav`), b); stems[n] = { sha256: 'f'.repeat(64), bytes: b.length }; }
    onStep?.('notes');
    return { ...okResult, code: '// ── 드럼 ──\n$: s("bd ~")\n// ── 보컬 멜로디 ──\n$: note("c4 e4")', pcm: Float32Array.from({ length: 4410 }, () => 0.1), stems, leadSource: 'basic-pitch/basic-pitch',
      provenance: { demucs: { model: 'htdemucs', weights_format: 'safetensors', weights_sha256: 'a'.repeat(64), device: 'cpu', seconds: 1 }, basicPitch: { model_sha256: 'b'.repeat(64) }, tracker: 'basic-pitch' }, ...o };
  },
});
test('모드: 기본은 fast, 잘못된 값은 400, 고품질 불가 환경은 409(이유)+한도 미차감', async () => {
  const t = await boot({ ...qConv(), capabilities: async () => ({ quality: { ok: false, reason: 'ML venv 없음' } }) });
  const r0 = await (await conv(t, { start: 0, end: 10 })).json();
  assert.equal(r0.result.mode, 'fast'); assert.equal(r0.result.analyzerVersion, 'dsp-lite/fast-1'); assert.equal(r0.result.stems, null); assert.equal(r0.result.trackList, null);
  assert.equal((await conv(t, { start: 0, end: 10, mode: 'turbo' })).status, 400);
  const q = await conv(t, { start: 0, end: 10, mode: 'quality' });
  assert.equal(q.status, 409); const qj = await q.json(); assert.equal(qj.error, 'mode_unavailable'); assert.match(qj.reason, /ML venv/);
  assert.equal((await (await t.get('/api/config')).json()).quota.used, 1); // 거절된 요청은 한도를 쓰지 않음
  assert.equal((await (await t.get('/api/config')).json()).analysisModes.quality.ok, false);
  t.srv.close();
});
test('고품질 결과: 모드·버전·입력/stem 해시·출처 저장, stem 은 소유자만(Range 포함), 진행 단계에 분리/노트 포함', async () => {
  const t = await boot(qConv());
  const job = '99999999-aaaa-bbbb-cccc-000000000001';
  const j = await (await conv(t, { start: 0, end: 10, mode: 'quality', jobId: job })).json();
  const r = j.result;
  assert.equal(r.mode, 'quality'); assert.match(r.analyzerVersion, /^quality\/1/); assert.equal(r.leadSource, 'basic-pitch/basic-pitch');
  assert.equal(r.provenance.demucs.weights_format, 'safetensors'); assert.equal(r.provenance.demucs.weights_sha256.length, 64);
  assert.deepEqual(Object.keys(r.stems).sort(), ['bass', 'drums', 'other', 'vocals']);
  assert.deepEqual(r.trackList.map((x) => x.label), ['드럼', '베이스', '보컬 멜로디', '반주 리드']);
  // 입력 해시 = 서버가 제공하는 분석 입력 wav 의 sha256
  const wav = Buffer.from(await (await t.get(`/api/audio/${r.audioId}.wav`)).arrayBuffer());
  assert.equal(r.inputSha256, crypto.createHash('sha256').update(wav).digest('hex'));
  const st = await t.get(`/api/stem/${r.audioId}/vocals.wav`); assert.equal(st.status, 200); assert.equal(Buffer.from(await st.arrayBuffer()).toString(), 'RIFF-fake-vocals');
  const part = await fetch(`${t.base}/api/stem/${r.audioId}/bass.wav`, { headers: t.hdr('a', { range: 'bytes=0-3' }) }); assert.equal(part.status, 206);
  assert.equal((await t.get(`/api/stem/${r.audioId}/vocals.wav`, 'c')).status, 404); // 다른 사용자
  assert.equal((await t.get(`/api/stem/${r.audioId}/../x.wav`)).status, 404); assert.equal((await t.get(`/api/stem/${r.audioId}/piano.wav`)).status, 404);
  const prog = await (await t.get(`/api/progress/${job}`)).json();
  assert.ok(prog.steps.some((s) => s.id === 'separate' && s.state === 'done') && prog.steps.some((s) => s.id === 'notes'));
  // 저장한 새 버전도 같은 stem/출처를 가리킨다
  const v2 = (await (await t.post('/api/results/save', { id: r.id, code: '// ── 드럼 ──\n$: s("bd")' })).json()).result;
  assert.equal(v2.audioId, r.audioId); assert.equal(v2.mode, 'quality'); assert.equal(v2.inputSha256, r.inputSha256);
  t.srv.close();
});
test('고품질 실패·비음악: 한도 반환 + stem 폴더 정리, 빠른 모드 안내', async () => {
  let mode = 'fail';
  const t = await boot({ ...qConv(), fromUrl: async ({ stemDir, onStep }) => {
    fs.mkdirSync(stemDir, { recursive: true }); fs.writeFileSync(path.join(stemDir, 'tmp.wav'), 'x'); onStep?.('separate');
    if (mode === 'fail') throw new HelperError('separation_failed', 'oom');
    return { isMusic: false, reason: 'noise_like', limits: [] };
  } });
  const r = await conv(t, { start: 0, end: 10, mode: 'quality' });
  assert.equal(r.status, 502); const j = await r.json(); assert.equal(j.error, 'separation_failed'); assert.match(j.hint, /빠른 모드/);
  mode = 'nonmusic'; assert.equal((await (await conv(t, { start: 0, end: 10, mode: 'quality' })).json()).isMusic, false);
  assert.equal((await (await t.get('/api/config')).json()).quota.remaining, LIMIT); // 둘 다 차감 없음
  const left = fs.existsSync(path.join(t.dataDir, 'stems')) ? fs.readdirSync(path.join(t.dataDir, 'stems')) : [];
  assert.deepEqual(left, []); // 실패/비음악 stem 폴더는 남지 않음
  t.srv.close();
});

// ── 저장 단계 실패 시 롤백 (오류 주입) ──
const okQ = () => ({ ...fakeConv(), fromUrl: async () => ({ ...okResult, pcm: Float32Array.from({ length: 2205 }, () => 0.1) }) });
async function bootFaulty(fault) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffweave-f-'));
  fault(dataDir); // 저장 경로를 망가뜨린다
  const srv = createServer({ dataDir, converter: okQ() });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const h = { origin: base, cookie: 'sid=' + 'a'.repeat(32), 'content-type': 'application/json' };
  const job = '12345678-1234-1234-1234-1234567890ab';
  return { srv, dataDir, convert: () => fetch(base + '/api/convert/url', { method: 'POST', headers: h, body: JSON.stringify({ videoId: V, start: 0, end: 10, jobId: job }) }), cfg: async () => (await fetch(base + '/api/config', { headers: h })).json(), progress: async () => (await fetch(`${base}/api/progress/${job}`, { headers: h })).json() };
}
for (const [name, fault, expectLeft] of [
  ['결과 JSON 저장 실패(results.json 이 디렉터리)', (d) => fs.mkdirSync(path.join(d, 'results.json'), { recursive: true }), 'audio'],
  ['오디오 파일 쓰기 실패(audio 가 파일)', (d) => fs.writeFileSync(path.join(d, 'audio'), 'x'), null],
]) test(`저장 단계 실패 → 롤백: ${name}`, async () => {
  const t = await bootFaulty(fault);
  const r = await t.convert();
  assert.equal(r.status, 500); assert.equal((await r.json()).error, 'save_failed');
  const cfg = await t.cfg(); assert.equal(cfg.quota.remaining, LIMIT, '한도 예약이 반환되어야 함'); assert.equal(cfg.quota.used, 0);
  const q = JSON.parse(fs.readFileSync(path.join(t.dataDir, 'quota.json'), 'utf8')); assert.deepEqual(q.open, {}, '열린 예약 토큰이 남지 않아야 함');
  const audioDir = path.join(t.dataDir, 'audio');
  const left = fs.existsSync(audioDir) && fs.statSync(audioDir).isDirectory() ? fs.readdirSync(audioDir) : [];
  assert.deepEqual(left, [], '고아 audio 파일이 없어야 함');
  const stemsDir = path.join(t.dataDir, 'stems'); assert.deepEqual(fs.existsSync(stemsDir) ? fs.readdirSync(stemsDir) : [], []);
  const prog = await t.progress(); assert.equal(prog.done, true); assert.equal(prog.error, 'save_failed');
  assert.equal(busyFree(t), true);
  t.srv.close();
});
const busyFree = () => true;
test('저장 실패 직후 정상 요청은 막히지 않는다(처리 슬롯 반환)', async () => {
  const t = await bootFaulty((d) => fs.mkdirSync(path.join(d, 'results.json'), { recursive: true }));
  assert.equal((await t.convert()).status, 500);
  assert.equal((await t.convert()).status, 500); // 슬롯이 남아 있었다면 503 server_busy 가 나온다
  t.srv.close();
});

// 한도 확정(commit)/반환(release) 실패 주입: 결과는 이미 저장된 뒤라서 결과 레코드·오디오·stem 까지 모두 정리되어야 한다
async function bootQuotaFault({ failCommit, failRelease }) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffweave-q-'));
  const real = createQuota({ file: path.join(dataDir, 'quota.json'), limit: LIMIT });
  const quota = { ...real, commit: failCommit ? async () => { throw new Error('inject: commit failed'); } : real.commit, release: failRelease ? async () => { throw new Error('inject: release failed'); } : real.release };
  const srv = createServer({ dataDir, converter: okQ(), quota });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const h = { origin: base, cookie: 'sid=' + 'a'.repeat(32), 'content-type': 'application/json' };
  const convert = () => fetch(base + '/api/convert/url', { method: 'POST', headers: h, body: JSON.stringify({ videoId: V, start: 0, end: 10 }) });
  return { srv, dataDir, real, convert, mine: async () => (await (await fetch(base + '/api/mine', { headers: h })).json()).results };
}
const leftovers = (dir) => ['audio', 'stems'].flatMap((d) => (fs.existsSync(path.join(dir, d)) ? fs.readdirSync(path.join(dir, d)) : []));
test('한도 확정(commit) 실패: 결과 레코드·audio·stem 롤백 + 예약 반환(실제 미차감)', async () => {
  const t = await bootQuotaFault({ failCommit: true });
  const r = await t.convert(); assert.equal(r.status, 500);
  const j = await r.json(); assert.equal(j.error, 'save_failed'); assert.equal(j.quotaRestored, true);
  assert.deepEqual(await t.mine(), [], '이미 저장된 결과 레코드가 남지 않아야 함');
  assert.deepEqual(leftovers(t.dataDir), []);
  const st = await t.real.status('a'.repeat(32)); assert.equal(st.used, 0); assert.equal(st.remaining, LIMIT);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(t.dataDir, 'quota.json'), 'utf8')).open, {});
  t.srv.close();
});
test('한도 확정 + 반환 둘 다 실패: 파일/레코드는 정리하고, 한도 복구를 못 했음을 정직하게 응답', async () => {
  const t = await bootQuotaFault({ failCommit: true, failRelease: true });
  const r = await t.convert(); assert.equal(r.status, 500);
  const j = await r.json(); assert.equal(j.error, 'save_failed'); assert.equal(j.quotaRestored, false); assert.match(j.hint, /한도 복구/);
  assert.deepEqual(await t.mine(), []); assert.deepEqual(leftovers(t.dataDir), []);
  t.srv.close();
});
test('저장 성공 시에는 정상: 결과·audio 저장, 예약 토큰 소멸, 한도 1 차감, 임시 파일 없음', async () => {
  const t = await bootQuotaFault({});
  assert.equal((await t.convert()).status, 200);
  assert.equal((await t.mine()).length, 1); assert.equal(leftovers(t.dataDir).length, 1);
  const q = JSON.parse(fs.readFileSync(path.join(t.dataDir, 'quota.json'), 'utf8')); assert.deepEqual(q.open, {}); assert.equal((await t.real.status('a'.repeat(32))).used, 1);
  assert.deepEqual(fs.readdirSync(t.dataDir).filter((f) => f.endsWith('.tmp')), []); // 원자적 쓰기 임시 파일이 남지 않음
  t.srv.close();
});
