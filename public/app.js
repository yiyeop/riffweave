import { parseYouTubeUrl, validateSegment, initialSegment, errorMessages, FREE_MAX_SECONDS, SAMPLE_URL } from '/shared/segment.js';
import { validateStrudelCode, highlightMap, activeAtoms } from '/shared/safe-code.js';

const $ = (id) => document.getElementById(id);
// 로딩 표시: 버튼 스피너 + 스켈레톤
const busy = (btn, on) => { btn.querySelector('.spin').hidden = !on; btn.disabled = on; };
const num = (el) => (el.value === '' ? NaN : Number(el.value));
// src: { kind:'url'|'file'|'demo', videoId?, file?, duration }
let demoDuration = null; // 서버(ffprobe)가 확정한 데모 길이
const okDuration = (d) => Number.isFinite(d) && d > 0; // audio.duration 은 Infinity/NaN 일 수 있어 loadedmetadata 만 믿지 않는다
let maxSec = FREE_MAX_SECONDS; // 서버 설정값(개발 모드에서는 더 클 수 있음)
let src = null, current = null /* 저장된 결과 레코드 */;

const SERVER_ERR = {
  daily_limit_reached: '오늘의 무료 신규 변환 한도를 사용했습니다. 위의 공개 결과를 둘러보세요.',
  server_busy: '다른 변환이 진행 중입니다. 잠시 후 다시 시도하세요.',
  youtube_blocked: 'YouTube가 오디오 다운로드를 거절했습니다(접근 제한). 우회하지 않습니다 — 아래 파일 업로드나 데모를 사용하세요.',
  youtube_login_required: '로그인/연령 확인이 필요한 영상이라 처리할 수 없습니다. 파일 업로드를 사용하세요.',
  video_unavailable: '비공개·삭제·지역 제한 영상입니다.',
  video_not_found: '영상을 찾을 수 없습니다.',
  helper_missing: '로컬 헬퍼(yt-dlp/ffmpeg)가 설치되어 있지 않습니다.',
  helper_timeout: '처리 시간이 초과되었습니다.',
  unreadable_audio: '읽을 수 없는 오디오 파일입니다.',
  payload_too_large: '파일이 너무 큽니다(최대 15MB).',
  converter_invalid_output: '변환 결과가 허용 문법 검증을 통과하지 못했습니다.',
  conversion_failed: '변환에 실패했습니다.',
  mode_unavailable: '이 모드는 지금 사용할 수 없습니다.',
  quality_unavailable: '고품질 모드를 실행할 수 없습니다. 빠른 모드로 다시 시도하세요.',
  separation_failed: '음원 분리에 실패했습니다. 빠른 모드로 다시 시도하세요. (한도는 차감되지 않았습니다)',
  notes_failed: '멜로디 노트 추출에 실패했습니다. 빠른 모드로 다시 시도하세요. (한도는 차감되지 않았습니다)',
};
const errText = (j) => (j.error === 'mode_unavailable' ? `고품질 모드를 쓸 수 없습니다: ${j.reason || ''} — 빠른 모드로 시도하세요.` : null) || SERVER_ERR[j.error] || (j.details ? j.details.map((e) => errorMessages(maxSec, j.duration ?? null)[e] || e).join(' ') : `오류: ${j.error}`) + (j.detail ? ` (${j.detail})` : '');

function refresh() {
  if (src?.duration == null) { $('convert').disabled = true; return false; } // 음원 길이가 확정되기 전에는 구간 검증/변환 불가(기본값 표시도 안 함)
  const start = num($('start')), end = num($('end'));
  const v = validateSegment({ start, end, duration: src?.duration ?? null, max: maxSec });
  $('segErr').textContent = v.ok ? '' : v.errors.map((e) => errorMessages(maxSec, src?.duration ?? null)[e]).join(' ');
  $('len').textContent = Number.isFinite(end - start) ? `선택 ${(end - start).toFixed(1)}초 / 최대 ${maxSec}초` : '';
  $('convert').disabled = !v.ok || src?.duration == null; // 30초 초과·음수·역순·길이초과면 요청 자체를 막는다
  return v.ok;
}

const modeValue = () => document.querySelector('input[name=mode]:checked')?.value || 'fast';
const MODE_LABEL = { fast: '빠른', sensitive: '민감 DSP(실험)', quality: '고품질' };
async function loadConfig() {
  const c = await (await fetch('/api/config')).json();
  const q = c.analysisModes?.quality; // 고품질은 실제로 실행 가능할 때만 활성화 (빈 버튼 금지)
  $('modeQuality').disabled = !q?.ok;
  $('modeNote').textContent = q?.ok ? `고품질 사용 가능 · 추적기 ${q.tracker} · 장치 ${c.device ?? 'cpu'}` : `고품질 사용 불가: ${q?.reason || '확인 필요'} — 빠른 모드를 사용하세요.`;
  if (!q?.ok && modeValue() === 'quality') document.querySelector('input[name=mode][value=fast]').checked = true;
  maxSec = c.maxSeconds; demoDuration = c.demoDuration; $('max').textContent = c.freeMaxSeconds; // 헤더는 무료 기준, 개발 모드 한도는 아래 devNote 에만 표시
  $('devNote').textContent = c.maxSeconds > c.freeMaxSeconds ? `개발 모드: 구간 최대 ${c.maxSeconds}초 허용 (무료 플랜 기준은 ${c.freeMaxSeconds}초)` : ''; $('dailyLimit').textContent = c.quota.limit;
  $('quota').textContent = `오늘 남은 무료 변환 ${c.quota.remaining}/${c.quota.limit}` + (c.demoCountsQuota ? '' : ' (데모 오디오는 횟수 차감 없음)');
  $('status').textContent = `분석기: ${c.analyzer} (단순 DSP) · URL은 로컬 헬퍼, 파일 업로드·데모는 항상 사용 가능 · 식별은 쿠키 기반 개발용`;
}

// 길이 확인 중 상태: 구간 영역은 보여주되 종료값을 비우고 입력·변환을 잠근다 (끝 시간을 임의로 30/60초로 채우지 않는다)
function pendingSegment(startVal = 0) {
  $('seg').hidden = false; $('result').hidden = true; $('convErr').textContent = ''; $('segErr').textContent = ''; $('clampNote').textContent = '';
  $('start').value = startVal; $('end').value = '';
  $('start').disabled = $('end').disabled = true; $('convert').disabled = true;
  $('len').textContent = '음원 길이를 확인하는 중…';
}
function openSegment(initFrom, duration) {
  $('start').disabled = $('end').disabled = false;
  $('seg').hidden = false; $('convErr').textContent = ''; $('result').hidden = true;
  const init = initialSegment(initFrom, duration, maxSec);
  $('start').value = init.start; $('end').value = init.end;
  $('clampNote').textContent = init.clamped ? `요청한 구간이 ${maxSec}초를 넘어 시작 후 ${maxSec}초로 조정했습니다.` : '';
  refresh();
}

async function loadPublic(q, owner = src) {
  const { results } = await (await fetch(`/api/public?${q}`)).json();
  if (owner !== src) return; // 그 사이 다른 음원을 골랐다면 이전 음원의 공개 결과는 버린다
  $('pub').hidden = false;
  $('pubList').replaceChildren(...(results.length ? results.map((r) => {
    const b = document.createElement('button'); b.className = 'sec'; b.style.margin = '2px';
    b.textContent = `v${r.version} · ${r.start}s–${r.end}s 열기`;
    b.onclick = () => showResult(r, true);
    return b;
  }) : [Object.assign(document.createElement('span'), { className: 'mut', textContent: '아직 공개된 결과가 없습니다.' })]));
}

// ---- URL ----
async function loadUrl(raw) {
  $('srcErr').textContent = ''; $('title').textContent = '';
  const p = parseYouTubeUrl(raw);
  if (!p) { $('srcErr').textContent = '올바른 YouTube URL이 아닙니다.'; return; }
  const mine = src = { kind: 'url', videoId: p.videoId, duration: null }; // 이 호출이 만든 음원 — 응답이 늦게 와도 현재 음원과 같을 때만 반영
  $('audio').hidden = true;
  $('preview').hidden = false; $('preview').src = `https://www.youtube-nocookie.com/embed/${p.videoId}?start=${Math.floor(p.start ?? 0)}`;
  pendingSegment(Math.floor(p.start ?? 0));
  loadPublic(`videoId=${p.videoId}`, mine);
  busy($('load'), true); $('titleSkel').hidden = false; // 메타데이터(제목·길이) 로딩 중
  let r, j;
  try { r = await fetch(`/api/meta?videoId=${p.videoId}`); j = await r.json(); }
  catch (e) { r = { ok: false }; j = { error: `네트워크: ${e.message}` }; }
  finally { if (src === mine) { busy($('load'), false); $('titleSkel').hidden = true; } }
  if (src !== mine) return; // stale 응답 폐기(다른 URL/파일/데모로 바뀜)
  if (!r.ok) { $('srcErr').textContent = errText(j); return; }
  if (!okDuration(j.duration)) { $('srcErr').textContent = '영상 길이를 확인할 수 없습니다.'; return; }
  mine.duration = j.duration;
  $('title').textContent = j.title ? `제목(메타데이터): ${j.title} · 길이 ${Math.round(j.duration)}초` : '';
  openSegment(p, j.duration); // 실제 길이로 초기 구간 재검증
}
$('load').onclick = () => loadUrl($('url').value);
$('sampleUrl').onclick = () => { $('url').value = SAMPLE_URL; loadUrl(SAMPLE_URL); };

// ---- 파일 / 데모 ----
function audioFrom(url, label, onReady, owner) {
  $('preview').hidden = true; $('preview').src = 'about:blank';
  const a = $('audio'); a.hidden = false; a.src = url;
  a.onloadedmetadata = () => { if (owner === src && okDuration(a.duration)) onReady(a.duration); }; // 다른 음원으로 바뀌었거나 길이가 유한하지 않으면 무시(아래 폴백)
  a.onerror = () => { if (owner !== src) return; $('srcErr').textContent = '브라우저가 이 파일을 재생/해석할 수 없습니다.'; };
  $('title').textContent = label;
}
$('file').onchange = () => {
  const f = $('file').files[0]; if (!f) return;
  $('srcErr').textContent = ''; $('pub').hidden = true;
  if (f.size > 15 * 1024 * 1024) { $('srcErr').textContent = '파일이 너무 큽니다(최대 15MB).'; return; }
  const mine = src = { kind: 'file', file: f, duration: null };
  pendingSegment();
  const ready = (d) => { if (mine.duration == null && src === mine && okDuration(d)) { mine.duration = d; openSegment({ start: null, end: null }, d); } };
  audioFrom(URL.createObjectURL(f), `파일: ${f.name}`, ready, mine);
  // 브라우저가 길이를 못 주면(Infinity/NaN) 파일을 직접 디코드해서 길이를 구한다
  setTimeout(async () => {
    if (mine.duration != null || src !== mine) return;
    try { const ac = new AudioContext(); const buf = await ac.decodeAudioData(await f.arrayBuffer()); ac.close(); ready(buf.duration); }
    catch { if (src === mine && mine.duration == null) $('srcErr').textContent = '이 파일의 길이를 확인할 수 없습니다. 다른 형식(wav/mp3/m4a)으로 시도하세요.'; }
  }, 1500);
};
$('demo').onclick = () => {
  $('srcErr').textContent = '';
  const mine = src = { kind: 'demo', duration: null };
  pendingSegment();
  audioFrom('/samples/demo.wav', '데모: 직접 합성한 110BPM 짧은 오디오 (저작권 무관)', () => {}, mine); // 미리듣기용일 뿐, 길이는 브라우저 값을 쓰지 않는다
  loadConfig().then(() => { // 서버(ffprobe)가 확정한 데모 길이로 초기화
    if (src !== mine) return;
    if (!okDuration(demoDuration)) { $('srcErr').textContent = '데모 길이를 서버에서 확인하지 못했습니다(ffprobe).'; return; }
    mine.duration = demoDuration; openSegment({ start: null, end: null }, demoDuration);
  });
  loadPublic('source=demo', mine);
};
$('start').oninput = $('end').oninput = refresh;

// ---- 변환 진행 상황 (서버가 실제로 수행 중인 단계를 폴링해서 표시) ----
let progTimer = null, progStart = 0;
// 단계 목록 대신 "지금 하는 일" 한 줄만 보여준다 (서버가 알려준 실제 단계)
function renderSteps(p) {
  const act = p.steps.find((x) => x.state === 'active') || [...p.steps].reverse().find((x) => x.state === 'error' || x.state === 'done');
  const done = p.steps.filter((x) => x.state === 'done').length;
  $('stepLine').className = `stepline${act?.state === 'error' ? ' error' : ''}`;
  $('stepLine').textContent = act ? `${act.state === 'error' ? '✕ ' : ''}${act.label}…` : '준비 중…';
  $('progTotal').textContent = `(${done}/${p.steps.length} · ${((Date.now() - progStart) / 1000).toFixed(0)}초)`;
}
function startProgress(jobId) {
  progStart = Date.now(); $('stepLine').className = 'stepline'; $('stepLine').textContent = '준비 중…'; $('progTotal').textContent = '';
  const tick = async () => {
    try { const r = await fetch(`/api/progress/${jobId}`); if (r.ok) renderSteps(await r.json()); } catch { /* 다음 틱에 재시도 */ }
    progTimer = setTimeout(tick, 350);
  };
  tick();
}
const stopProgress = () => clearTimeout(progTimer);

// ---- 변환 ----
$('convert').onclick = async () => {
  if (!refresh()) return;
  const start = num($('start')), end = num($('end'));
  $('convErr').textContent = ''; busy($('convert'), true);
  const jobId = crypto.randomUUID();
  $('result').hidden = true; $('resultSkel').hidden = false; $('resultSkel').scrollIntoView({ block: 'nearest' }); startProgress(jobId);
  try {
    let r;
    if (src.kind === 'url') r = await fetch('/api/convert/url', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ videoId: src.videoId, start, end, jobId, mode: modeValue() }) });
    else if (src.kind === 'demo') r = await fetch('/api/convert/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ start, end, jobId, mode: modeValue() }) });
    else r = await fetch(`/api/convert/upload?start=${start}&end=${end}&job=${jobId}&mode=${modeValue()}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: src.file });
    const j = await r.json();
    if (!r.ok) $('convErr').textContent = errText(j);
    else if (!j.isMusic) $('convErr').textContent = `음악으로 판별되지 않아 변환하지 않았습니다(사유: ${j.reason}). 한도는 차감되지 않았습니다. 판별은 휴리스틱입니다.`;
    else { $('convErr').textContent = ''; showResult(j.result, false, j.limits); }
  } catch (e) { $('convErr').textContent = `요청 실패: ${e.message}`; }
  stopProgress(); busy($('convert'), false); $('resultSkel').hidden = true;
  await loadConfig(); refresh();
};

// ---- 결과/편집/저장/공유 ----
function showResult(r, fromPublic, limits) {
  current = fromPublic ? null : r; // 공개 결과는 읽기만(저장은 내 결과 기준)
  $('result').hidden = false; setCode(r.code);
  $('resultMeta').textContent = `v${r.version} · ${r.source} · ${r.start}s–${r.end}s` + (r.metrics ? ` · 추정 ${r.metrics.bpm}BPM` : '') + (fromPublic ? ' · 공개 결과 — 읽기 전용입니다. 코드를 고쳐 ▶ 재생해 볼 수는 있지만 저장·공유·루프 선택은 내가 직접 변환한 결과에서만 됩니다.' : '');
  $('share').checked = !!r.shared; $('share').disabled = fromPublic;
  if (limits) $('limits').innerHTML = '<ul class="lim">' + limits.map((l) => `<li>${l.replace(/</g, '&lt;')}</li>`).join('') + '</ul>';
  checkCode(); listVersions(); setupLoop(r, fromPublic); renderProvenance(r); renderTracks(r, fromPublic);
  stopAnalyzed(); origRec = r; const own = !!r.audioId && !fromPublic;
  $('origPlay').disabled = !own; $('loopHear').disabled = !own; analyzed.hidden = !own;
  // src 가 없으면 <audio controls> 가 '미디어를 재생할 수 없음'(비활성)으로 보이므로, 결과가 뜨는 즉시 연결한다
  if (own) { analyzed.preload = 'metadata'; analyzed.src = `/api/audio/${r.audioId}.wav`; } else { analyzed.removeAttribute('src'); analyzed.load(); }
  $('origNote').textContent = own ? '' : fromPublic ? '공개 결과는 변환 오디오를 제공하지 않습니다(소유자만).' : '이 결과에는 변환 오디오가 없습니다.';
}
// ---- 코드 하이라이트 (Strudel 처럼 지금 소리 나는 음을 표시) ----
const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
let hlRanges = [], hlKey = '';
function renderHl(ranges = []) { // 입력창 뒤의 <pre> 에 같은 글자를 그리고 울리는 원소만 표시
  const text = $('code').value;
  let html = '', pos = 0;
  for (const line of text.split('\n')) {
    const start = pos, end = pos + line.length;
    if (/^\s*\/\//.test(line)) html += `<span class="cm">${esc(line)}</span>`;
    else {
      let at = start;
      for (const [a, b] of ranges) if (a >= start && b <= end) { html += esc(text.slice(at, a)) + `<span class="on">${esc(text.slice(a, b))}</span>`; at = b; }
      html += esc(text.slice(at, end));
    }
    html += '\n'; pos = end + 1;
  }
  $('hl').innerHTML = html;
  syncScroll();
}
function syncScroll() { $('hl').scrollTop = $('code').scrollTop; $('hl').scrollLeft = $('code').scrollLeft; }
$('code').addEventListener('scroll', syncScroll);
let playedMap = null, playedCode = '', playedCps = 0.5, playing = false, lastCycle = 0;
const HL_LATENCY_S = 0.1; // 스케줄러 시계가 실제 소리보다 앞서는 정도(Strudel latency)
function clearHl() { playedMap = null; hlKey = ''; renderHl(); }
function setCode(text) { $('code').value = text; clearHl(); }
function onPos(cycle) {
  lastCycle = cycle;
  if (!playedMap) return;
  const ranges = activeAtoms(playedMap, cycle - HL_LATENCY_S * playedCps, mutedTracks);
  const key = JSON.stringify(ranges);
  if (key !== hlKey) { hlKey = key; renderHl(ranges); }
}

// ---- 모드/버전/출처 표시, 트랙별 듣기·음소거 ----
let mutedTracks = new Set(), trackRec = null;
function renderProvenance(r) {
  const p = r.provenance, bits = [`모드 ${MODE_LABEL[r.mode] || r.mode || '빠른'}`, r.analyzerVersion, r.inputSha256 ? `입력 ${r.inputSha256.slice(0, 8)}` : null, r.leadSource ? `멜로디 ${r.leadSource}` : null];
  if (r.stems) bits.push('stem ' + Object.entries(r.stems).map(([k, v]) => `${k}:${v.sha256.slice(0, 6)}`).join(' '));
  if (p?.demucs) bits.push(`${p.demucs.model} ${p.demucs.weights_format} ${p.demucs.weights_sha256.slice(0, 8)} · ${p.demucs.device} ${p.demucs.seconds}s`);
  if (p?.basicPitch) bits.push(`BasicPitch ${p.basicPitch.model_sha256.slice(0, 8)}`);
  $('provLine').textContent = bits.filter(Boolean).join(' · ');
}
function renderTracks(r, fromPublic) {
  trackRec = r; mutedTracks = new Set();
  const own = !!r.trackList && !fromPublic;
  $('trackBox').hidden = !own;
  if (!own) { $('tracks').replaceChildren(); return; }
  $('tracks').replaceChildren(...r.trackList.map((t) => {
    const row = document.createElement('div'); row.className = 'trk';
    const nm = Object.assign(document.createElement('span'), { className: 'nm', textContent: t.label });
    const listen = Object.assign(document.createElement('button'), { className: 'sec', textContent: `▶ ${t.stem} stem 듣기` });
    listen.onclick = () => playAnalyzed(r, 0, Infinity, `/api/stem/${r.audioId}/${t.stem}.wav`);
    const lab = document.createElement('label'); const cb = Object.assign(document.createElement('input'), { type: 'checkbox' });
    cb.onchange = () => { cb.checked ? mutedTracks.add(t.label) : mutedTracks.delete(t.label); if (playing) $('play').click(); else onPos(lastCycle); };
    lab.append(cb, ' 코드 음소거');
    row.append(nm, listen, lab); return row;
  }));
}

function checkCode() {
  const v = validateStrudelCode($('code').value);
  $('codeErr').textContent = v.ok ? '' : v.errors.join(' / ');
  $('play').disabled = !v.ok; $('save').disabled = !v.ok || !current;
  $('save').title = current ? '' : '공개 결과는 저장할 수 없습니다(내가 변환한 결과에서만 저장)';
  return v;
}
$('code').oninput = () => { if ($('code').value !== playedCode) clearHl(); else renderHl(); checkCode(); }; // 고치면 하이라이트 해제(재생 중인 코드와 달라짐)
$('lint').onclick = () => { const v = validateStrudelCode($('code').value); if (v.ok) setCode(v.code); checkCode(); };
async function listVersions() {
  if (!current) { $('versions').textContent = ''; return; }
  const { results } = await (await fetch('/api/mine')).json();
  const root = current.parentId ?? current.id;
  const vs = results.filter((x) => x.id === root || x.parentId === root).sort((a, b) => a.version - b.version);
  $('versions').replaceChildren(document.createTextNode('내 버전: '), ...vs.map((x) => {
    const b = document.createElement('button'); b.className = 'sec'; b.style.margin = '2px'; b.textContent = `v${x.version}${x.shared ? '(공개)' : ''}`;
    b.onclick = () => showResult(x, false); return b;
  }));
}
$('save').onclick = async () => {
  const r = await fetch('/api/results/save', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: current.id, code: $('code').value }) });
  const j = await r.json();
  if (!r.ok) { $('codeErr').textContent = errText(j); return; }
  showResult(j.result, false);
};
$('share').onchange = async () => {
  const r = await fetch('/api/share', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: current.id, shared: $('share').checked }) });
  if (!r.ok) $('codeErr').textContent = errText(await r.json()); else { current.shared = $('share').checked; listVersions(); }
};

// ---- 루프 구간 선택 ----
let loopRec = null;
function setupLoop(r, fromPublic) {
  loopRec = !fromPublic && r.loopInfo ? r : null;
  $('loopBox').hidden = !loopRec;
  $('loopErr').textContent = '';
  if (!loopRec) return;
  const { bars } = r.loopInfo;
  $('loopFrom').max = bars; $('loopFrom').value = r.loop ? r.loop.fromBar + 1 : 1;
  if (r.loop) $('loopLen').value = String(r.loop.bars);
  updateLoopTime();
}
function loopRange() {
  const { barSec, phaseSec, bars } = loopRec.loopInfo;
  const from = Math.max(1, Math.min(bars, Math.floor(num($('loopFrom')) || 1))) - 1;
  const len = Number($('loopLen').value);
  const rel0 = phaseSec + from * barSec, rel1 = rel0 + Math.min(len, bars - from) * barSec;
  return { from, len, rel0, rel1, abs0: loopRec.start + rel0, abs1: loopRec.start + rel1 };
}
function updateLoopTime() {
  if (!loopRec) return;
  const { bars } = loopRec.loopInfo, r = loopRange();
  $('loopTime').textContent = `전체 ${bars}마디 중 · 원본 ${r.abs0.toFixed(1)}~${r.abs1.toFixed(1)}초`;
}
$('loopFrom').oninput = $('loopLen').onchange = updateLoopTime;
$('loopMake').onclick = async () => {
  const r = loopRange(); $('loopErr').textContent = '';
  const res = await fetch('/api/results/loop', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: loopRec.id, fromBar: r.from, bars: r.len }) });
  const j = await res.json();
  if (!res.ok) { $('loopErr').textContent = j.error === 'invalid_loop_range' ? `범위가 잘못됐습니다 (전체 ${j.bars}마디, 최대 ${j.maxLoopBars}마디 길이).` : errText(j); return; }
  showResult(j.result, false);
};
$('loopHear').onclick = () => { const r = loopRange(); playAnalyzed(loopRec, r.rel0, r.rel1); };

// ---- 변환된 오디오 듣기 (유튜브 음원 -> [변환된 오디오] -> 코드 의 가운데 단계) ----
// 서버가 선택 구간을 트림·모노 22.05kHz 로 변환해 dsp-lite 에 넣은 바로 그 오디오. 결과 소유자만 받을 수 있다(개발용, 재시작 시 삭제).
let origRec = null, origStopAt = null;
const analyzed = $('analyzedAudio');
function stopAnalyzed() {
  analyzed.pause();
  if (origStopAt) { analyzed.removeEventListener('timeupdate', origStopAt); origStopAt = null; }
}
function playAnalyzed(r, rel0 = 0, rel1 = Infinity, urlOverride = null) { // rel: 변환 오디오(또는 stem) 파일 안의 초(= 선택 구간 시작 기준)
  if (!r?.audioId || r !== current) return;
  $('stop').click(); stopAnalyzed(); // 변환음(Strudel)과 겹치지 않게
  const url = urlOverride || `/api/audio/${r.audioId}.wav`;
  if (!analyzed.src.endsWith(url)) { analyzed.src = url; }
  const go = () => {
    analyzed.currentTime = rel0; analyzed.play();
    if (Number.isFinite(rel1)) { origStopAt = () => { if (analyzed.currentTime >= rel1) stopAnalyzed(); }; analyzed.addEventListener('timeupdate', origStopAt); }
    $('origNote').textContent = Number.isFinite(rel1) ? `변환 오디오 ${rel0.toFixed(1)}~${rel1.toFixed(1)}초 재생 중` : '변환 오디오 재생 중';
  };
  analyzed.readyState >= 1 ? go() : analyzed.addEventListener('loadedmetadata', go, { once: true });
  analyzed.onerror = () => { $('origNote').textContent = '변환 오디오를 불러오지 못했습니다(서버 재시작으로 삭제되었을 수 있음).'; };
}
$('origPlay').onclick = () => playAnalyzed(origRec);
$('origStop').onclick = () => { stopAnalyzed(); $('origNote').textContent = ''; };

// ---- 격리 재생 ----
let player = $('player');
let watchdog = null, stopTimer = null;
const resetPlayer = (note) => { // iframe 을 교체하면 소리·타이머가 확실히 끊긴다
  clearTimeout(watchdog); clearTimeout(stopTimer);
  const fresh = player.cloneNode(false); fresh.src = '/player.html';
  player.replaceWith(fresh); player = fresh;
  if (note) $('playState').textContent = note;
  clearHl();
};
addEventListener('message', (e) => {
  if (e.source !== player.contentWindow) return;
  const m = e.data || {};
  if (m.type === 'pos') { onPos(m.cycle); return; }
  if (m.type !== 'status') return;
  playing = m.state === 'playing' || (playing && m.state === 'loading');
  if (['stopped', 'error', 'idle'].includes(m.state)) { playing = false; clearHl(); }
  if (['playing', 'error', 'stopped', 'idle'].includes(m.state)) clearTimeout(watchdog);
  if (m.state === 'stopped') clearTimeout(stopTimer);
  $('playState').textContent = { loading: '불러오는 중… (처음엔 드럼 샘플을 받느라 몇 초 걸립니다)', playing: `재생 중${m.msg ? ` — ${m.msg}` : ''}`, stopped: '정지됨', error: `재생 오류: ${m.msg || ''}`, idle: '' }[m.state] || '';
});
$('play').onclick = () => {
  const v = checkCode(); if (!v.ok) return;
  stopAnalyzed(); $('origNote').textContent = '';
  clearTimeout(stopTimer);
  if ($('code').value !== v.code) setCode(v.code); // 하이라이트 위치가 맞도록 정렬된 코드로 통일(주석·내용 동일)
  playedCode = v.code; playedMap = highlightMap(v.code); hlKey = '';
  playedCps = Number(/setcps\(([\d.]+)\)/.exec(v.code)?.[1]) || 0.5;
  player.contentWindow.postMessage({ type: 'play', code: v.code, muted: [...mutedTracks] }, '*');
  clearTimeout(watchdog);
  watchdog = setTimeout(() => resetPlayer('재생기가 응답하지 않아 종료했습니다(샘플 로드 지연 또는 과부하). 다시 눌러보세요.'), 25000);
};
$('stop').onclick = () => {
  clearTimeout(watchdog);
  player.contentWindow.postMessage({ type: 'stop' }, '*');
  $('playState').textContent = '정지 중…'; clearHl();
  stopTimer = setTimeout(() => resetPlayer('정지됨 (재생기를 강제로 교체했습니다)'), 1200); // 확인 응답이 없으면 강제 종료
};

loadConfig();

renderHl();
