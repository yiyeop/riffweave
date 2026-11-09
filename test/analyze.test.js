import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { analyze, buildCode, drumPatterns } from '../src/analysis/analyze.js';
import { validateStrudelCode } from '../src/shared/safe-code.js';
import { DEMO, renderDemo } from '../scripts/make-demo.js';

const SR = 22050;
test('데모: 템포·킥/스네어/하이햇·음 복원, 생성 코드가 허용문법 통과', () => {
  const r = analyze(renderDemo());
  assert.equal(r.isMusic, true);
  assert.ok(Math.abs(r.metrics.bpm - DEMO.bpm) <= 2, `bpm ${r.metrics.bpm}`);
  const pat = (v) => r.tracks.drums[v]?.map((x, i) => (x !== '~' ? i : -1)).filter((i) => i >= 0);
  assert.deepEqual(pat('bd'), DEMO.kick); assert.deepEqual(pat('sd'), DEMO.snare); assert.deepEqual(pat('hh'), DEMO.hat);
  const lead = r.tracks.lead.filter((m) => m != null);
  assert.ok(lead.length > 20); assert.ok(lead.every((m) => [60, 62, 64, 67, 69].includes(m)), 'lead 음이 데모 음 집합에 속함');
  assert.ok(validateStrudelCode(r.code).ok);
});
test('입력에 따라 결과가 달라진다 (고정 출력 아님): 템포 변경', () => {
  const a = analyze(renderDemo());
  const slow = new Float32Array(Math.floor(renderDemo().length * 1.25)); // 시간축 늘이기(최근접) -> 88BPM
  const src = renderDemo(); for (let i = 0; i < slow.length; i++) slow[i] = src[Math.floor(i / 1.25)];
  const b = analyze(slow);
  assert.ok(Math.abs(b.metrics.bpm - 88) <= 3, `bpm ${b.metrics.bpm}`); assert.notEqual(a.code, b.code);
});
test('무음/짧음/백색잡음/단순 사인은 음악 아님', () => {
  assert.equal(analyze(new Float32Array(SR * 10)).isMusic, false);
  assert.equal(analyze(new Float32Array(100)).isMusic, false);
  let s = 1; const noise = Float32Array.from({ length: SR * 10 }, () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32 - 0.5) * 0.6);
  assert.equal(analyze(noise).isMusic, false);
});
test('말소리(macOS say)는 음악 아님 — 휴리스틱 한계 확인용', { skip: process.platform !== 'darwin' }, () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'say-'));
  try {
    execFileSync('say', ['-o', path.join(d, 's.aiff'), 'This is a spoken sentence without any music, only talking for a while to test the detector.']);
    const pcm = execFileSync('ffmpeg', ['-v', 'error', '-i', path.join(d, 's.aiff'), '-ac', '1', '-ar', '22050', '-f', 'f32le', 'pipe:1'], { maxBuffer: 1 << 26 });
    const r = analyze(Float32Array.from(new Float32Array(pcm.buffer, pcm.byteOffset, pcm.length / 4)));
    console.log('speech ->', r.isMusic, r.reason, JSON.stringify(r.metrics));
    assert.equal(r.isMusic, false);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('루프 구간 선택: 고른 마디만 코드에 담기고 드럼은 그 마디 기준으로 재집계', () => {
  const r = analyze(renderDemo());
  const full = r.code;
  const loop = buildCode(r.analysis, { fromBar: 2, bars: 2 });
  assert.match(loop, /루프: 마디 3~4/);
  assert.notEqual(loop, full);
  const v = validateStrudelCode(loop); assert.ok(v.ok, String(v.errors));
  // 마디 2개짜리 베이스 패턴은 <a b> 2개 그룹만 가진다
  const bassLine = loop.split('\n').find((l) => l.includes('sawtooth'));
  assert.equal((bassLine.match(/\[[^\]]*\]/g) || []).length, 2);
  // 드럼 합의는 선택 마디 안에서도 데모 패턴 유지
  const d = drumPatterns(r.analysis, 2, 2);
  const idx = (a) => a.map((x, i) => (x !== '~' ? i : -1)).filter((i) => i >= 0);
  assert.deepEqual(idx(d.bd), DEMO.kick); assert.deepEqual(idx(d.sd), DEMO.snare);
  assert.equal(buildCode(r.analysis, { fromBar: r.analysis.bars, bars: 1 }), null); // 범위 밖
});

import { bpMelody } from '../src/analysis/analyze.js';
test('모드: fast 는 기존 리드 추적, sensitive 는 V2 — 데모에서 둘 다 정답 음 집합', () => {
  const pcm = renderDemo();
  const fast = analyze(pcm, 22050, { mode: 'fast' }), sens = analyze(pcm, 22050, { mode: 'sensitive' });
  assert.equal(fast.mode, 'fast'); assert.equal(sens.mode, 'sensitive'); assert.equal(fast.leadSource, 'dsp-fast'); assert.equal(sens.leadSource, 'dsp-v2');
  const ok = new Set([60, 62, 64, 67, 69]);
  for (const r of [fast, sens]) assert.ok(r.tracks.lead.filter((m) => m != null).every((m) => ok.has(m)));
  assert.equal(analyze(pcm).mode, 'fast'); // 기본은 fast
});
test('Basic Pitch 노트 → 스텝 선율: 겹치면 amp 최대, 쉼표는 null', () => {
  const notes = [{ start: 0, end: 1, midi: 60, amp: 0.4 }, { start: 0.5, end: 1.5, midi: 64, amp: 0.9 }, { start: 2, end: 2.2, midi: 67, amp: 0.5 }];
  const centers = [0.25, 0.75, 1.25, 1.75, 2.1].map((t) => t * 22050);
  assert.deepEqual(bpMelody(notes, centers), [60, 64, 64, null, 67]);
});
test('quality 컨텍스트: stem 입력이면 보컬/반주 리드와 라벨이 코드에 분리되어 나온다 (분리 모델 없이 동일 신호로 배선만 검증)', () => {
  const pcm = renderDemo();
  const r = analyze(pcm, 22050, { mode: 'quality', skipGate: true, stems: { bass: pcm, vocals: pcm, other: pcm }, bp: { vocals: [{ start: 0, end: 20, midi: 64, amp: 0.8 }], other: [{ start: 0, end: 20, midi: 48, amp: 0.7 }] } });
  assert.equal(r.mode, 'quality'); assert.equal(r.leadSource, 'basic-pitch/basic-pitch');
  assert.ok(r.code.includes('// ── 보컬 멜로디 ──') && r.code.includes('// ── 반주 리드 ──'));
  assert.ok(r.tracks.lead.every((m) => m == null || m === 64) && r.tracks.lead2.every((m) => m == null || m === 48));
  const v = validateStrudelCode(r.code); assert.ok(v.ok, String(v.errors)); assert.deepEqual(v.tracks.slice(-2), ['보컬 멜로디', '반주 리드']);
  // 루프 구간 선택도 lead2 를 포함해 동작
  assert.ok(buildCode(r.analysis, { fromBar: 1, bars: 2 }).includes('반주 리드'));
});
