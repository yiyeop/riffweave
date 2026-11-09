// Strudel 코드 "허용 문법" 검증기 + 정렬기 (프론트·재생 iframe·서버 공용).
// 임의 JS 는 실행하지 않는다. 문법에 맞는 코드만 통과하고, 통과한 코드는 린트 규칙대로 재출력된다.
//
//   program := (comment | statement)*
//   statement := 'setcps(' NUMBER ')' | '$:' base ('.' method)*
//   base := ('note'|'n'|'s'|'sound') '(' MINI ')'     MINI := "..." | `...`(여러 줄)
//   method := NAME '(' (NUMBER | MINI) ')'            NAME 은 METHODS 허용 목록만
//
// ── 린트 규칙 (출력 형식) ──────────────────────────
//  1. 한 줄은 44자 이내(가능한 경우), 들여쓰기 2칸
//  2. 한 줄에 안 들어가면 메서드를 한 줄에 하나씩(.gain(0.5) …)
//  3. 긴 패턴은 백틱 블록: `<` 아래 마디(그룹)마다 한 줄, 마디가 길면 접어서 정렬
//  4. 섹션 주석(// ──) 앞에는 빈 줄, 여러 줄 문장 뒤에도 빈 줄
export const MAX_CODE_LENGTH = 20000;
export const MAX_PATTERNS = 6;
export const MAX_CHAIN = 8;
export const MAX_EVENTS_PER_CYCLE = 64;
export const MAX_EVENTS_PER_SEC_PATTERN = 100;
export const MAX_EVENTS_PER_SEC_TOTAL = 300;
export const POSTGAIN = 0.5; // 재생 시 모든 패턴에 강제 적용되는 음량 상한
export const LINT_WIDTH = 44; // 모바일 세로 화면(약 45열)에서 줄바꿈 없이 보이는 폭
const DEFAULT_CPS = 0.5;

// ── 1. 미니표기 (평면 문법만: * / ! @ , | 불가) ────────────
const ATOM = {
  note: /^(~|_|[a-g][#b]?-?\d)$/,
  n: /^(~|_|\d{1,3})$/,
  s: /^(~|_|[a-z][a-z0-9]*(:\d{1,2})?)$/,
  bank: /^[A-Za-z0-9]+$/,
};
const KIND = { note: 'note', n: 'n', s: 's', sound: 's', bank: 'bank' };

/** @returns {{tokens: string[], events: number}} cycle 당 이벤트 수 포함 */
function parseMini(str, name) {
  const kind = KIND[name];
  if (str.length > 4000) throw new Error('문자열이 너무 깁니다');
  const tokens = str.match(/\[|\]|<|>|[^\s[\]<>]+/g) || [];
  if (tokens.join('').length !== str.replace(/\s+/g, '').length) throw new Error('미니표기 해석 불가');
  const spans = [...str.matchAll(/\[|\]|<|>|[^\s[\]<>]+/g)].map((m) => [m.index, m.index + m[0].length]);
  if (kind === 'bank') {
    if (tokens.length !== 1 || !ATOM.bank.test(tokens[0])) throw new Error('bank 이름 형식 오류');
    return { tokens, spans, events: 0 };
  }
  let i = 0;
  const seq = (close, depth, inAlt) => {
    let ev = 0;
    let altMax = 0;
    let altMode = false;
    while (i < tokens.length) {
      const t = tokens[i++];
      if (t === close) return altMode ? altMax : ev;
      if (t === ']' || t === '>') throw new Error('괄호 짝 오류');
      if (t === '[') {
        if (depth >= 2) throw new Error('[ ] 중첩은 2단계까지');
        const e = seq(']', depth + 1, inAlt);
        if (inAlt) altMax = Math.max(altMax, e);
        else ev += e;
      } else if (t === '<') {
        if (depth > 0 || inAlt) throw new Error('< > 는 최상위에서 1단계만');
        ev += seq('>', depth + 1, true);
      } else {
        if (!ATOM[kind].test(t)) throw new Error(`허용되지 않는 원소: ${t.slice(0, 12)}`);
        if (kind === 'n' && !'~_'.includes(t) && Number(t) > 127) throw new Error('n 은 0~127');
        if (inAlt && depth === 1) { altMax = Math.max(altMax, 1); altMode = true; } else ev += 1;
      }
    }
    if (close) throw new Error('괄호가 닫히지 않음');
    return ev;
  };
  const events = seq(null, 0, false);
  if (events > MAX_EVENTS_PER_CYCLE) throw new Error(`cycle 당 이벤트 ${events}개 > ${MAX_EVENTS_PER_CYCLE}`);
  return { tokens, spans, events };
}

// 토큰 -> 한 줄 문자열 (재생용 / 길이 판단용)
const flat = (tokens) => tokens.join(' ').replace(/([[<]) /g, '$1').replace(/ ([\]>])/g, '$1');

// 최상위 단위 분할: 원소 하나 또는 [...] 그룹 하나
function units(tokens) {
  const out = [];
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i] !== '[') { out.push([tokens[i]]); continue; }
    let d = 0;
    const s = i;
    for (; i < tokens.length; i++) { if (tokens[i] === '[') d++; if (tokens[i] === ']' && --d === 0) break; }
    out.push(tokens.slice(s, i + 1));
  }
  return out;
}

// 단위들을 width 안에서 "균등하게" 접는다(16스텝 마디 -> 8+8). first/cont 는 줄 머리, last 는 마지막 줄 꼬리.
function fill(us, first, cont, last, width, minLines = 1) {
  const texts = us.map(flat);
  for (let k = Math.min(minLines, us.length); k <= us.length; k++) {
    const per = Math.ceil(us.length / k);
    const lines = [];
    for (let i = 0; i < us.length; i += per) {
      const head = i === 0 ? first : cont;
      const tail = i + per >= us.length ? last : '';
      lines.push(head + texts.slice(i, i + per).join(' ') + tail);
    }
    if (lines.every((l) => l.length <= width) || k === us.length) return lines;
  }
  return [first + texts.join(' ') + last];
}

// 긴 미니표기를 줄 목록으로 (백틱 블록 내부)
function miniLines(tokens, width) {
  const body = tokens[0] === '<' && tokens.at(-1) === '>' ? tokens.slice(1, -1) : null;
  const group = (u, w) => {
    const text = flat(u);
    if (text.length <= w || u[0] !== '[') return [text];
    return fill(units(u.slice(1, -1)), '[', ' ', ']', w);
  };
  if (body) return ['<', ...units(body).flatMap((u) => group(u, width - 4).map((l) => `  ${l}`)), '>'];
  return fill(units(tokens), '', '', '', width, 2); // 블록으로 접는 평면 패턴은 항상 2줄 이상으로 균등 분할
}

// ── 2. 토크나이저 ───────────────────────────────
const TOKEN = /[ \t\r]*(?:(\n)|(\/\/[^\n]*)|([A-Za-z_][A-Za-z0-9_]*)|(-?\d+(?:\.\d+)?)|"([^"\n`\\]*)"|`([^`\\$]*)`|(\$:)|([().,]))/y;

function tokenize(src) {
  const out = [];
  let pos = 0;
  let line = 1;
  while (pos < src.length) {
    if (/^\s*$/.test(src.slice(pos))) break;
    TOKEN.lastIndex = pos;
    const m = TOKEN.exec(src);
    if (!m) throw Object.assign(new Error(`허용되지 않는 문자: "${src.slice(pos).trim().slice(0, 12)}"`), { line });
    pos = TOKEN.lastIndex;
    if (m[1] !== undefined) { line++; continue; }
    if (m[2] !== undefined) out.push({ t: 'comment', v: m[2].trimEnd().slice(0, 200), line });
    else if (m[3] !== undefined) out.push({ t: 'id', v: m[3], line });
    else if (m[4] !== undefined) out.push({ t: 'num', v: Number(m[4]), line });
    else if (m[5] !== undefined) out.push({ t: 'str', v: m[5], line, from: pos - m[5].length - 1 });
    else if (m[6] !== undefined) { out.push({ t: 'str', v: m[6], line, from: pos - m[6].length - 1 }); line += (m[6].match(/\n/g) || []).length; }
    else if (m[7] !== undefined) out.push({ t: 'dollar', line });
    else out.push({ t: 'p', v: m[8], line });
  }
  return out;
}

// ── 3. 파서 (문법 + 범위 검사) ─────────────────────
const BASES = new Set(['note', 'n', 's', 'sound']);
const METHODS = {
  s: 'str', sound: 'str', note: 'str', n: 'str', bank: 'str', // 문자열 전용
  gain: [0, 1], lpf: [20, 20000], hpf: [20, 20000], pan: [0, 1], // 이하 숫자 리터럴 전용
  attack: [0, 4], release: [0, 4], decay: [0, 4], sustain: [0, 1],
  room: [0, 1], delay: [0, 1], slow: [0.25, 8], fast: [0.25, 8],
};
const fmtNum = (n) => String(Number(n.toFixed(4)));
const fail = (msg, line) => Object.assign(new Error(msg), { line });

function parse(src) {
  const toks = tokenize(src);
  let p = 0;
  const items = [];
  let track = null; // 직전 섹션 주석('// ── 드럼 ──')의 이름 = 이후 패턴이 속한 트랙
  const next = () => toks[p++];
  const expect = (v) => {
    const t = next();
    if (!t || t.t !== 'p' || t.v !== v) throw fail(`'${v}' 필요`, t?.line);
  };
  const call = (name, allowed) => {
    expect('(');
    const a = next();
    if (!a) throw new Error('인자 필요');
    let arg;
    if (allowed === 'str') {
      if (a.t !== 'str') throw fail(`${name}() 는 문자열 인자만`, a.line);
      try { arg = { mini: { ...parseMini(a.v, name), from: a.from } }; } catch (e) { throw fail(e.message, a.line); }
    } else {
      if (a.t !== 'num') throw fail(`${name}() 는 숫자 리터럴만 (문자열·패턴 불가)`, a.line);
      if (a.v < allowed[0] || a.v > allowed[1]) throw fail(`${name} 값 ${a.v} 은 ${allowed[0]}~${allowed[1]} 범위여야 함`, a.line);
      arg = { num: a.v };
    }
    expect(')');
    return { name, ...arg };
  };

  while (p < toks.length) {
    const t = toks[p];
    if (t.t === 'comment') {
      items.push({ type: 'comment', text: t.v }); p++;
      const m = /^\/\/ ── (.+?) ──/.exec(t.v); if (m) track = m[1].replace(/\s*\(.*$/, '').trim();
      continue;
    }
    if (t.t === 'id' && t.v === 'setcps') {
      p++; expect('(');
      const n = next();
      if (!n || n.t !== 'num' || n.v < 0.1 || n.v > 2) throw fail('setcps 는 0.1~2 사이 숫자', t.line);
      expect(')');
      items.push({ type: 'cps', v: n.v, line: t.line });
      continue;
    }
    if (t.t !== 'dollar') throw fail("문장은 'setcps(..)' 또는 '$:' 로 시작해야 합니다", t.line);
    p++;
    const b = next();
    if (!b || b.t !== 'id' || !BASES.has(b.v)) throw fail(`패턴은 ${[...BASES].join('/')}(...) 로 시작`, t.line);
    const base = call(b.v, 'str');
    const methods = [];
    let tempoMod = 0;
    while (toks[p] && toks[p].t === 'p' && toks[p].v === '.') {
      p++;
      if (methods.length >= MAX_CHAIN) throw fail(`체인은 메서드 ${MAX_CHAIN}개까지`, t.line);
      const m = next();
      if (!m || m.t !== 'id' || !Object.hasOwn(METHODS, m.v)) throw fail(`허용되지 않는 함수: ${m?.v ?? ''}`, m?.line ?? t.line);
      if ((m.v === 'fast' || m.v === 'slow') && ++tempoMod > 1) throw fail('fast/slow 는 패턴당 한 번만', m.line);
      methods.push(call(m.v, METHODS[m.v]));
    }
    items.push({ type: 'pat', base, methods, line: t.line, track });
  }
  return items;
}

// ── 4. 정렬 출력 ────────────────────────────────
const callFlat = (c) => `${c.name}(${c.num !== undefined ? fmtNum(c.num) : `"${flat(c.mini.tokens)}"`})`;

// 호출 하나를 줄 목록으로. 짧으면 한 줄, 길면 백틱 블록 (indent: 호출 시작 들여쓰기)
function callLines(c, indent, prefix = '', cont = indent) {
  const inline = `${indent}${prefix}${callFlat(c)}`;
  if (c.num !== undefined || inline.length <= LINT_WIDTH) return [inline];
  const body = miniLines(c.mini.tokens, LINT_WIDTH - cont.length);
  const lines = body.map((l, k) => (k === 0 ? l : `${cont}${l}`));
  lines[0] = `${indent}${prefix}${c.name}(\`${lines[0]}`;
  lines[lines.length - 1] += '`)';
  return lines;
}

function patternLines(it) {
  const oneLine = `$: ${[it.base, ...it.methods].map(callFlat).join('.')}`;
  if (oneLine.length <= LINT_WIDTH) return [oneLine];
  return [...callLines(it.base, '', '$: ', '  '), ...it.methods.flatMap((m) => callLines(m, '  ', '.'))];
}

function format(items) {
  const out = [];
  let prev = null;
  let prevMulti = false;
  for (const it of items) {
    const lines = it.type === 'comment' ? [it.text] : it.type === 'cps' ? [`setcps(${fmtNum(it.v)})`] : patternLines(it);
    const section = it.type === 'comment' && it.text.startsWith('// ──');
    if (prev && ((section && prev.type !== 'comment') || prevMulti)) out.push('');
    out.push(...lines);
    prev = it;
    prevMulti = lines.length > 1;
  }
  return out.join('\n');
}

// 재생용: 패턴마다 한 줄 + 음량 상한 강제
const playCodeOf = (items, muted = null) => items
  .filter((it) => it.type !== 'comment' && !(it.type === 'pat' && muted && it.track && muted.has(it.track)))
  .map((it) => (it.type === 'cps'
    ? `setcps(${fmtNum(it.v)})`
    : `$: ${[it.base, ...it.methods].map(callFlat).join('.')}.postgain(${POSTGAIN})`))
  .join('\n');

// ── 5. 공개 API ────────────────────────────────
/** @returns {{ok:true, code:string, playCode:string} | {ok:false, errors:string[]}} */
export function validateStrudelCode(input, { muted = [] } = {}) {
  if (typeof input !== 'string') return { ok: false, errors: ['코드가 문자열이 아닙니다.'] };
  if (input.length > MAX_CODE_LENGTH) return { ok: false, errors: ['코드가 너무 깁니다.'] };
  let items;
  try { items = parse(input); } catch (e) { return { ok: false, errors: [`${e.line ? `${e.line}행: ` : ''}${e.message}`] }; }

  const pats = items.filter((it) => it.type === 'pat');
  if (!pats.length) return { ok: false, errors: ['재생할 패턴($:)이 없습니다.'] };
  if (pats.length > MAX_PATTERNS) return { ok: false, errors: [`패턴은 최대 ${MAX_PATTERNS}개`] };
  if (items.filter((it) => it.type === 'cps').length > 1) return { ok: false, errors: ['setcps 는 한 번만'] };

  // 최종 밀도(이벤트/초) = cycle당 이벤트 × fast/slow 배율 × cps
  const cps = items.find((it) => it.type === 'cps')?.v ?? DEFAULT_CPS;
  const errors = [];
  let total = 0;
  for (const it of pats) {
    const ev = Math.max(it.base.mini.events, ...it.methods.filter((m) => m.mini).map((m) => m.mini.events));
    const f = it.methods.find((m) => m.name === 'fast' || m.name === 'slow');
    const factor = !f ? 1 : f.name === 'fast' ? f.num : 1 / f.num;
    const eps = ev * factor * cps;
    total += eps;
    if (eps > MAX_EVENTS_PER_SEC_PATTERN) errors.push(`${it.line}행: 초당 이벤트 ${Math.round(eps)}개 > ${MAX_EVENTS_PER_SEC_PATTERN}`);
  }
  if (total > MAX_EVENTS_PER_SEC_TOTAL) errors.push(`전체 초당 이벤트 ${Math.round(total)}개 > ${MAX_EVENTS_PER_SEC_TOTAL}`);
  if (errors.length) return { ok: false, errors };
  const mutedSet = new Set(muted);
  const audible = pats.filter((it) => !(it.track && mutedSet.has(it.track))).length;
  return { ok: true, code: format(items), playCode: audible ? playCodeOf(items, mutedSet) : '', tracks: [...new Set(pats.map((it) => it.track).filter(Boolean))], audible };
}

// ── 6. 재생 위치 하이라이트 (Strudel 처럼 "지금 소리 나는 음"을 코드에 표시) ──────────
// 정렬된(canonical) 코드의 글자 위치와 마디(cycle) 시각으로부터 울리고 있는 원소의 [시작, 끝) 를 계산한다.
function treeOf(tokens) {
  let i = 0;
  const seq = (close) => {
    const ch = [];
    while (i < tokens.length) {
      const t = tokens[i++];
      if (t === close) break;
      if (t === '[') ch.push({ k: 'seq', c: seq(']') });
      else if (t === '<') ch.push({ k: 'alt', c: seq('>') });
      else ch.push({ k: 'atom', i: i - 1, t });
    }
    return ch;
  };
  return { k: 'seq', c: seq(null) };
}

/** 코드 -> 패턴별 {tree, spans, from, factor}. 코드가 허용 문법이 아니면 null */
export function highlightMap(code) {
  let items;
  try { items = parse(code); } catch { return null; }
  return items.filter((it) => it.type === 'pat').map((it) => {
    const f = it.methods.find((m) => m.name === 'fast' || m.name === 'slow');
    const { tokens, spans, from } = it.base.mini;
    return { track: it.track, tree: treeOf(tokens), tokens, spans, from, factor: !f ? 1 : f.name === 'fast' ? f.num : 1 / f.num };
  });
}

// 한 마디(cyc) 안의 리프 원소를 시간순으로 펼친다: [{ i(토큰 번호), t0, w }]
function leaves(node, t0, w, cyc, out) {
  if (node.k === 'atom') { out.push({ i: node.i, t: node.t, t0, w }); return; }
  if (node.k === 'alt') { if (node.c.length) leaves(node.c[cyc % node.c.length], t0, w, cyc, out); return; }
  const n = node.c.length;
  node.c.forEach((c, j) => leaves(c, t0 + (w * j) / n, w / n, cyc, out));
}

/** cycle 시각에 울리고 있는 원소들의 글자 범위 [[start, end], ...] (쉼표(~)는 제외, _ 는 앞 음을 이어서 표시) */
export function activeAtoms(map, cycle, muted = null) {
  const out = [];
  if (!map || !Number.isFinite(cycle) || cycle < 0) return out;
  for (const p of map) {
    if (muted && p.track && muted.has(p.track)) continue; // 음소거된 트랙은 하이라이트하지 않음
    const c = cycle * p.factor, cyc = Math.floor(c), t = c - cyc;
    const ls = [];
    leaves(p.tree, 0, 1, cyc, ls);
    let k = ls.findIndex((l) => t >= l.t0 && t < l.t0 + l.w);
    if (k < 0) continue;
    while (k >= 0 && ls[k].t === '_') k--; // 지속음: 시작된 원소를 계속 표시
    if (k < 0 || ls[k].t === '~') continue;
    const sp = p.spans[ls[k].i];
    out.push([p.from + sp[0], p.from + sp[1]]);
  }
  return out;
}
