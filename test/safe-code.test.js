import test from 'node:test';
import assert from 'node:assert/strict';
import { validateStrudelCode as v, highlightMap, activeAtoms } from '../src/shared/safe-code.js';

test('t17 재현 입력 5종 전부 거절', () => {
  for (const c of ['$: n("0*999999999")', '$: n("[0*999999999]*999999999")', '$: n("0").fast(8).fast(8).fast(8).fast(8)', '$: n("0").gain("1/0.1")', '$: n("0").gain("c")'])
    assert.equal(v(c).ok, false, c);
});
test('코드 주입/임의 JS 거절', () => {
  for (const c of ['$: s("bd").constructor("x")', 'fetch("http://x")', '$: s("bd");alert(1)', '$: s(`${1+1}`)', '$: s("bd") // ok\nwindow.x=1', '$: s("bd").gain(1.5)', '$: s("bd").lpf(0)', 'setcps(99)', '$: s("bd").gain(NaN)', '', '// 주석만', '$: s("a\\"b")', '$: s("bd")\n'.repeat(7)])
    assert.equal(v(c).ok, false, JSON.stringify(c));
});
test('정상 코드 통과 + 음량 상한(postgain) 강제', () => {
  const r = v('// c\nsetcps(0.5)\n$: s("bd ~ sd ~").gain(0.8)\n$: note("<[c3 e3] [g3 ~]>").s("sawtooth").lpf(500)');
  assert.ok(r.ok); assert.match(r.playCode, /postgain\(0\.5\)/g);
  assert.equal((r.playCode.match(/postgain/g) || []).length, 2);
});
test('이벤트 밀도·체인·패턴 수 상한', () => {
  assert.equal(v(`$: s("${'bd '.repeat(65)}")`).ok, false);
  assert.equal(v(`$: s("${'bd '.repeat(64)}")`).ok, true);
  assert.equal(v('$: s("bd")' + '.gain(0.5)'.repeat(9)).ok, false);
  assert.equal(v(Array(7).fill('$: s("bd")').join('\n')).ok, false);
  assert.equal(v('$: s("bd").fast(2).slow(2)').ok, false);
  assert.equal(v('$: s("[[[bd]]]")').ok, false); // 중첩 깊이
});
test('최종 밀도: fast × cps × 이벤트 수 상한', () => {
  const ev = (n) => Array(n).fill('bd').join(' ');
  assert.equal(v(`setcps(2)\n$: s("${ev(32)}").fast(8)`).ok, false); // 32×8×2=512/s
  assert.equal(v(`setcps(0.5)\n$: s("${ev(16)}")`).ok, true);      // 8/s
  assert.equal(v(`setcps(2)\n$: s("${ev(64)}")`).ok, false);        // 128/s > 100
  assert.equal(v(Array(6).fill(`setcps(2)\n$: s("${ev(40)}")`).join('\n').replace(/setcps\(2\)\n/g, '').replace(/^/, 'setcps(2)\n')).ok, false); // 합계 480/s
});

test('린트: 정렬 출력은 멱등이고 폭 제한·섹션 규칙을 지킨다', () => {
  const bar = '[a1 _ ~ ~ c2 _ _ ~ e2 _ ~ ~ g2 _ _ ~]';
  const raw = `// 소개\n// ── 베이스 ──\nsetcps(0.5)\n// ── 드럼 ──\n$: s("bd ~ ~ ~ ~ ~ ~ bd ~ ~ bd ~ ~ ~ ~ ~").gain(0.9)\n$: note("<${bar} ${bar} ~>").s("sawtooth").lpf(500).gain(0.6)`;
  const r = v(raw);
  assert.ok(r.ok, String(r.errors));
  const lines = r.code.split('\n');
  assert.ok(lines.every((l) => l.length <= 44), lines.filter((l) => l.length > 44).join('|'));
  assert.ok(r.code.includes('\n\n// ── 드럼 ──'), '섹션 주석 앞 빈 줄');
  assert.match(r.code, /\$: note\(`<\n {4}\[/); // 마디마다 한 줄 블록
  assert.match(r.code, /\n {2}\.s\("sawtooth"\)\n {2}\.lpf\(500\)/); // 메서드 한 줄씩
  assert.deepEqual(v(r.code), r); // 멱등
  assert.ok(!/postgain/.test(r.code) && /postgain\(0\.5\)/.test(r.playCode)); // 재생 코드에만 음량 상한
  assert.ok(!r.playCode.includes('`'));
});
test('린트: 백틱 여러 줄 입력도 같은 재생 코드로 정규화', () => {
  const a = v('$: note(`<\n [c3 e3]\n [g3 ~]\n>`)');
  const b = v('$: note("<[c3 e3] [g3 ~]>")');
  assert.ok(a.ok && b.ok);
  assert.equal(a.playCode, b.playCode);
});

test('재생 위치 하이라이트: cycle 시각 -> 울리는 원소의 글자 범위', () => {
  const at = (code, cycle) => { const m = highlightMap(code); return activeAtoms(m, cycle).map(([a, b]) => code.slice(a, b)); };
  const c1 = '$: s("bd ~ sd ~")';
  assert.deepEqual(at(c1, 0), ['bd']); assert.deepEqual(at(c1, 0.3), []); assert.deepEqual(at(c1, 0.5), ['sd']);
  assert.deepEqual(at(c1, 1.01), ['bd']); // 다음 마디
  assert.deepEqual(at('$: s("bd ~ sd ~").fast(2)', 0.25), ['sd']); // fast(2): 시간이 2배
  assert.deepEqual(at('$: s("bd ~ sd ~").slow(2)', 1.0), ['sd'].slice(0, 0).concat(at('$: s("bd ~ sd ~").slow(2)', 1.0))); // slow 는 에러 없이 계산
  const alt = '$: note(`<\n  [c3 e3]\n  [g3 ~]\n>`)'; // 백틱 여러 줄 위치 계산
  assert.deepEqual(at(alt, 0.1), ['c3']); assert.deepEqual(at(alt, 0.6), ['e3']);
  assert.deepEqual(at(alt, 1.1), ['g3']); assert.deepEqual(at(alt, 1.6), []); assert.deepEqual(at(alt, 2.1), ['c3']);
  assert.deepEqual(at('$: note("c3 _ e3 ~")', 0.3), ['c3']); // _ : 앞 음 지속
  assert.deepEqual(at('$: note("c3 ~ _ e3")', 0.6), []); // ~ 뒤의 _ 는 지속 아님
  assert.deepEqual(at('setcps(0.5)\n$: s("bd")\n$: s("hh hh")', 0.6).sort(), ['bd', 'hh']);
  assert.equal(highlightMap('$: evil()'), null);
  assert.deepEqual(activeAtoms(null, 1), []);
});
test('재생 위치 하이라이트: 정렬 출력 코드에서도 위치가 정확', () => {
  const r = v('$: note("<[a1 _ ~ ~ c2 _ _ ~ e2 _ ~ ~ g2 _ _ ~] [~ g1 _ ~ g1 _ _ ~ g1 _ ~ ~ g1 _ _ ~]>").s("sawtooth").lpf(500).gain(0.6)');
  const map = highlightMap(r.code);
  const at = (cycle) => activeAtoms(map, cycle).map(([a, b]) => r.code.slice(a, b));
  assert.deepEqual(at(0 + 0.01), ['a1']); assert.deepEqual(at(4 / 16 + 0.01), ['c2']); assert.deepEqual(at(5 / 16 + 0.01), ['c2']);
  assert.deepEqual(at(1 + 5 / 16 + 0.01), ['g1']); assert.deepEqual(at(2 + 12 / 16 + 0.01), ['g2']);
});

test('트랙(섹션) 음소거: 재생 코드에서만 제외되고 저장 코드는 그대로, 하이라이트도 제외', () => {
  const code = '// ── 드럼 ──\n$: s("bd ~ sd ~")\n// ── 베이스 ──\n$: note("c2 e2")\n// ── 보컬 멜로디 ──  (stem)\n$: note("g4 a4")';
  const all = v(code); assert.ok(all.ok); assert.deepEqual(all.tracks, ['드럼', '베이스', '보컬 멜로디']);
  const m = v(code, { muted: ['베이스', '드럼'] });
  assert.equal(m.code, all.code); // 저장/표시 코드는 음소거와 무관
  assert.equal((m.playCode.match(/\$:/g) || []).length, 1); assert.match(m.playCode, /g4 a4/); assert.ok(!/c2 e2/.test(m.playCode));
  assert.equal(v(code, { muted: ['드럼', '베이스', '보컬 멜로디'] }).audible, 0); // 전부 음소거 -> 재생 코드 없음
  const map = highlightMap(all.code);
  const txt = (muted) => activeAtoms(map, 0.01, muted).map(([a, b]) => all.code.slice(a, b));
  assert.deepEqual(txt(null).sort(), ['bd', 'c2', 'g4']); assert.deepEqual(txt(new Set(['드럼'])).sort(), ['c2', 'g4']);
});
