// 프론트·서버 공용 구간 검증. 브라우저와 Node 모두에서 동작하도록 의존성 없음.
export const FREE_MAX_SECONDS = 30;
export const DAILY_FREE_CONVERSIONS = 10; // 무료 플랜: 하루 신규 변환 횟수 (원안 1회 → 10회로 변경)
// 사용자 지정 초기 샘플 입력 링크. 음원 취득 권한이 확보됐다는 뜻이 아님(docs/product-brief.md 참고).
export const DURATION_TOLERANCE = 0.1; // 브라우저/ffprobe 가 읽은 길이의 소수점 차이 흡수(초)
export const SAMPLE_URL = 'https://www.youtube.com/watch?v=s4Ow55AbdCg';

const ID_RE = /^[A-Za-z0-9_-]{11}$/;

/** "90", "1m30s", "1h2m3s" -> 초(number) | null */
export function parseTimeParam(raw) {
  if (raw == null || raw === '') return null;
  const s = String(raw).trim();
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s);
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?$/.exec(s);
  if (!m || (!m[1] && !m[2] && !m[3])) return null;
  return Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0);
}

/** YouTube URL -> { videoId, start, end } | null. start/end 는 없으면 null. */
export function parseYouTubeUrl(input) {
  let u;
  try { u = new URL(String(input).trim()); } catch { return null; }
  const host = u.hostname.replace(/^www\.|^m\./, '');
  let id = null;
  if (host === 'youtu.be') id = u.pathname.slice(1).split('/')[0];
  else if (host === 'youtube.com' || host === 'music.youtube.com') {
    if (u.pathname === '/watch') id = u.searchParams.get('v');
    else {
      const m = /^\/(?:shorts|embed|live)\/([^/]+)/.exec(u.pathname);
      if (m) id = m[1];
    }
  }
  if (!id || !ID_RE.test(id)) return null;
  const start = parseTimeParam(u.searchParams.get('t') ?? u.searchParams.get('start'));
  const end = parseTimeParam(u.searchParams.get('end'));
  return { videoId: id, start, end };
}

/**
 * 구간 검증. duration 이 null 이면(프론트에서 아직 모를 때) 길이 초과 검사만 건너뛴다.
 * 서버는 반드시 duration 을 확보해서 호출해야 한다.
 * @returns {{ok: boolean, errors: string[]}}
 */
export function validateSegment({ start, end, duration = null, max = FREE_MAX_SECONDS }) {
  const errors = [];
  const num = (v) => typeof v === 'number' && Number.isFinite(v);
  if (!num(start) || !num(end)) return { ok: false, errors: ['not_a_number'] };
  if (start < 0 || end < 0) errors.push('negative');
  if (start >= end) errors.push('start_not_before_end');
  if (duration !== null && !num(duration)) errors.push('unknown_duration'); // Infinity/NaN 길이로 검사를 건너뛰지 못하게
  if (num(duration) && (start > duration + DURATION_TOLERANCE || end > duration + DURATION_TOLERANCE)) errors.push('exceeds_video_duration');
  if (end - start > max + 1e-9) errors.push('too_long');
  return { ok: errors.length === 0, errors };
}

/** URL 시간 파라미터로 초기 구간을 만든다. 30초 초과면 start+30 으로 잘라 clamped=true. */
export function initialSegment({ start, end }, duration = null, max = FREE_MAX_SECONDS) {
  const s = start ?? 0;
  let e = end ?? s + max;
  let clamped = false;
  if (e - s > max) { e = s + max; clamped = true; }
  if (Number.isFinite(duration) && e > duration) e = Math.floor(duration * 10) / 10; // 소수 첫째 자리 내림
  return { start: s, end: e, clamped };
}

export const errorMessages = (max = FREE_MAX_SECONDS, duration = null) => ({
  not_a_number: '시작·종료 시간을 숫자로 입력하세요.',
  unknown_duration: '음원 길이를 확인할 수 없어 구간을 검증할 수 없습니다.',
  negative: '시간은 0초 이상이어야 합니다.',
  start_not_before_end: '시작 시간은 종료 시간보다 앞서야 합니다.',
  exceeds_video_duration: duration != null ? `선택 구간이 음원 길이(${duration.toFixed(1)}초)를 넘었습니다. 종료 시간을 ${Math.floor(duration * 10) / 10}초 이하로 줄여주세요.` : '선택 구간이 영상 길이를 넘었습니다.',
  too_long: `선택 구간은 최대 ${max}초입니다.`,
});
export const ERROR_MESSAGES = errorMessages();
