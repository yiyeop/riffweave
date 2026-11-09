import { execFile } from 'node:child_process';
import { promises as fs, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 로컬 개발 헬퍼: yt-dlp / ffmpeg 를 "인자 배열"로만 호출한다(셸 문자열 금지).
// - 쿠키·로그인·DRM·접근제한 우회는 하지 않는다 (--ignore-config 로 사용자 설정의 cookies 주입도 차단).
// - 공개 영상 접근이 막히면 구체적 오류 코드로 실패하고 업로드를 안내한다.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const localYt = path.join(ROOT, '.tools/venv/bin/yt-dlp');
export const YTDLP = process.env.YTDLP_BIN || (existsSync(localYt) ? localYt : 'yt-dlp');
export const FFMPEG = process.env.FFMPEG_BIN || 'ffmpeg';
export const FFPROBE = process.env.FFPROBE_BIN || 'ffprobe';

export const LIMITS = {
  maxDownloadBytes: 30 * 1024 * 1024,
  ytMetaTimeoutMs: 30_000,
  ytDownloadTimeoutMs: 90_000,
  ffmpegTimeoutMs: 60_000,
  maxUploadBytes: 15 * 1024 * 1024,
};
const ID_RE = /^[A-Za-z0-9_-]{11}$/;
export const watchUrl = (videoId) => {
  if (!ID_RE.test(videoId)) throw Object.assign(new Error('invalid_video_id'), { code: 'invalid_video_id' });
  return `https://www.youtube.com/watch?v=${videoId}`; // 항상 youtube.com 으로 재구성 (임의 URL/호스트 불가)
};

export class HelperError extends Error {
  constructor(code, detail = '') { super(code); this.code = code; this.detail = detail; }
}

export function run(bin, args, { timeout, maxBuffer = 1 << 20, encoding = 'utf8' } = {}) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout, maxBuffer, encoding, windowsHide: true }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout);
      if (err.code === 'ENOENT') return reject(new HelperError('helper_missing', bin));
      if (err.killed || err.signal === 'SIGTERM') return reject(new HelperError('helper_timeout', bin));
      reject(new HelperError('helper_failed', String(stderr || err.message).slice(-600)));
    });
  });
}

export function classifyYtError(e) {
  if (!(e instanceof HelperError)) return e;
  if (e.code !== 'helper_failed') return e;
  const d = e.detail;
  if (/403|Forbidden/i.test(d)) return new HelperError('youtube_blocked', '다운로드가 403으로 거절됨(yt-dlp 업데이트 또는 접근 제한). 쿠키/우회는 사용하지 않습니다.');
  if (/Sign in|confirm you.re not a bot|login|age/i.test(d)) return new HelperError('youtube_login_required', '로그인/연령 확인이 필요한 영상');
  if (/Private|unavailable|removed|not available|copyright/i.test(d)) return new HelperError('video_unavailable', '비공개·삭제·지역 제한 영상');
  if (/exceeds|max-filesize|larger than/i.test(d)) return new HelperError('file_too_large', '오디오가 크기 제한을 초과');
  return e;
}

const COMMON = ['--ignore-config', '--no-update', '--no-playlist', '--no-warnings'];

export async function ytMeta(videoId) {
  try {
    const out = await run(YTDLP, [...COMMON, '--skip-download', '--print', '%(title)s', '--print', '%(duration)s', '--', watchUrl(videoId)], { timeout: LIMITS.ytMetaTimeoutMs });
    const [title, dur] = out.trim().split('\n');
    const duration = Number(dur);
    if (!Number.isFinite(duration) || duration <= 0) return null; // 라이브 등
    return { title, duration };
  } catch (e) { throw classifyYtError(e); }
}

/** 전체 bestaudio(≤30MB)를 tmpDir 에 받는다. (--download-sections 는 ffmpeg 단계에서 403이 나 사용하지 않음) */
export async function ytDownloadAudio(videoId, tmpDir) {
  try {
    await run(YTDLP, [...COMMON, '-f', 'bestaudio', '--max-filesize', String(LIMITS.maxDownloadBytes), '-o', path.join(tmpDir, 'src.%(ext)s'), '--', watchUrl(videoId)], { timeout: LIMITS.ytDownloadTimeoutMs });
  } catch (e) { throw classifyYtError(e); }
  const f = (await fs.readdir(tmpDir)).find((n) => n.startsWith('src.'));
  if (!f) throw new HelperError('helper_failed', '다운로드 결과 파일 없음');
  return path.join(tmpDir, f);
}

export async function probeDuration(file) {
  const out = await run(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { timeout: 15_000 });
  const d = Number(out.trim());
  return Number.isFinite(d) && d > 0 ? d : null;
}

/** 선택 구간을 22050Hz mono float32 PCM 으로 디코드. 길이는 30초(+여유)로 하드캡. */
export async function decodePcm(file, { start, end, maxSeconds = 30 }) {
  const dur = Math.min(end - start, maxSeconds + 1);
  const buf = await run(FFMPEG, ['-v', 'error', '-ss', String(start), '-t', String(dur), '-i', file, '-vn', '-ac', '1', '-ar', '22050', '-f', 'f32le', 'pipe:1'],
    { timeout: LIMITS.ffmpegTimeoutMs, maxBuffer: 22050 * 4 * (maxSeconds + 3), encoding: 'buffer' });
  const pcm = new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 4));
  return Float32Array.from(pcm); // 정렬 보장 복사
}

/** 선택 구간을 44.1kHz 스테레오 16bit wav 로 저장 — Demucs 입력(원본 해상도 보존; 22k 분석 PCM 을 업샘플해 쓰지 않는다) */
export async function decodeStereo44k(file, { start, end, maxSeconds = 30 }, outWav) {
  const dur = Math.min(end - start, maxSeconds + 1);
  await run(FFMPEG, ['-v', 'error', '-y', '-ss', String(start), '-t', String(dur), '-i', file, '-vn', '-ac', '2', '-ar', '44100', '-c:a', 'pcm_s16le', outWav], { timeout: LIMITS.ffmpegTimeoutMs });
  return outWav;
}
