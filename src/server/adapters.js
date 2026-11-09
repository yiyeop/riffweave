/**
 * 외부 연동 지점. 기본값은 "미구성"이며 가짜 결과를 만들지 않는다.
 *
 * videoMeta(videoId) -> { duration:number(초) }            영상 길이 확인 (YouTube Data API v3, YOUTUBE_API_KEY)
 * convert({videoId,start,end}) -> { isMusic:boolean, code?:string }
 *     음악 여부 판별 + Strudel 코드 변환. 입력 음원은 허용된 경로(사용자 직접 업로드,
 *     라이선스 보유, 권리자 제공 등)로만 확보해야 하며 YouTube 무단 추출을 전제로 하지 않는다.
 *     구현체는 createServer({adapters:{convert}}) 로 주입한다.
 */
export function defaultAdapters(env = process.env) {
  return {
    videoMeta: env.YOUTUBE_API_KEY ? youtubeDataApiMeta(env.YOUTUBE_API_KEY) : null,
    convert: null,
  };
}

function youtubeDataApiMeta(key) {
  return async (videoId) => {
    const r = await fetch(`https://www.googleapis.com/youtube/v3/videos?part=contentDetails&id=${videoId}&key=${key}`);
    if (!r.ok) throw new Error(`youtube_api_${r.status}`);
    const item = (await r.json()).items?.[0];
    if (!item) return null; // 존재하지 않거나 비공개
    const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(item.contentDetails.duration);
    if (!m) return null; // 라이브 등
    return { duration: Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0) };
  };
}
