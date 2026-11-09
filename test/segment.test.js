import test from 'node:test';
import assert from 'node:assert/strict';
import { validateSegment, parseYouTubeUrl, initialSegment, errorMessages } from '../src/shared/segment.js';

const codes = (a) => validateSegment(a).errors;

test('30초 경계: 30 허용, 30.01 차단', () => {
  assert.equal(validateSegment({ start: 10, end: 40, duration: 100 }).ok, true);
  assert.deepEqual(codes({ start: 10, end: 40.01, duration: 100 }), ['too_long']);
});
test('음수·역순·동일', () => {
  assert.ok(codes({ start: -1, end: 5 }).includes('negative'));
  assert.ok(codes({ start: 5, end: 5 }).includes('start_not_before_end'));
  assert.ok(codes({ start: 9, end: 3 }).includes('start_not_before_end'));
});
test('영상 길이 초과', () => {
  assert.ok(codes({ start: 90, end: 105, duration: 100 }).includes('exceeds_video_duration'));
  assert.ok(codes({ start: 101, end: 102, duration: 100 }).includes('exceeds_video_duration'));
  assert.equal(validateSegment({ start: 80, end: 100, duration: 100 }).ok, true);
});
test('숫자 아님 / NaN / Infinity', () => {
  for (const v of [NaN, Infinity, '5', null, undefined]) assert.deepEqual(codes({ start: v, end: 10 }), ['not_a_number']);
});
test('URL 파싱과 시간 파라미터', () => {
  assert.deepEqual(parseYouTubeUrl('https://youtu.be/dQw4w9WgXcQ?t=90'), { videoId: 'dQw4w9WgXcQ', start: 90, end: null });
  assert.deepEqual(parseYouTubeUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1m30s&end=110'), { videoId: 'dQw4w9WgXcQ', start: 90, end: 110 });
  assert.equal(parseYouTubeUrl('https://evil.com/watch?v=dQw4w9WgXcQ'), null);
  assert.equal(parseYouTubeUrl('https://youtu.be/short'), null);
});
test('초기 구간: 기본 30초, 초과 URL 구간은 클램프, 영상 끝 보정', () => {
  assert.deepEqual(initialSegment({ start: null, end: null }), { start: 0, end: 30, clamped: false });
  assert.deepEqual(initialSegment({ start: 10, end: 100 }), { start: 10, end: 40, clamped: true });
  assert.deepEqual(initialSegment({ start: 90, end: null }, 100), { start: 90, end: 100, clamped: false });
});

import { SAMPLE_URL } from '../src/shared/segment.js';
test('샘플 URL 파싱 및 기본 구간 0~30', () => {
  const p = parseYouTubeUrl(SAMPLE_URL);
  assert.equal(p.videoId, 's4Ow55AbdCg');
  assert.deepEqual(initialSegment(p), { start: 0, end: 30, clamped: false });
  assert.deepEqual(initialSegment(p, 20), { start: 0, end: 20, clamped: false }); // 짧은 영상은 길이로 보정
});

test('길이 비교는 소수점 차이(±0.1초)를 허용하되 그 이상은 차단 (데모 17.4545초 회귀)', () => {
  assert.equal(validateSegment({ start: 0, end: 17.454558 + 0.0001, duration: 17.4545 }).ok, true);
  assert.ok(validateSegment({ start: 0, end: 17.7, duration: 17.4545 }).errors.includes('exceeds_video_duration'));
  assert.equal(initialSegment({ start: null, end: null }, 17.4545).end, 17.4);
});

test('길이 초과 오류 문구에 실제 음원 길이와 권장 종료 시간이 들어간다', () => {
  const msg = errorMessages(30, 17.4545).exceeds_video_duration;
  assert.match(msg, /17\.5초/); assert.match(msg, /17\.4초 이하/);
  assert.match(errorMessages(30).exceeds_video_duration, /영상 길이/); // 길이를 모를 때의 기본 문구
});

test('길이가 Infinity/NaN 이면 검사를 건너뛰지 않고 오류, 초기 구간도 한도로 부풀지 않는다', () => {
  for (const d of [Infinity, NaN, -Infinity]) assert.ok(validateSegment({ start: 0, end: 60, duration: d, max: 60 }).errors.includes('unknown_duration'), String(d));
  assert.equal(validateSegment({ start: 0, end: 10, duration: null }).ok, true); // null = 아직 모름(프론트가 변환을 막음)
  assert.equal(initialSegment({ start: null, end: null }, 17.4545, 60).end, 17.4); // 확정된 짧은 음원은 한도(60)가 아니라 음원 길이로
  assert.ok(errorMessages(30).unknown_duration);
});
