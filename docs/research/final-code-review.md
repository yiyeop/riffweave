# Riffweave 최종 수정 리뷰

검토 기준: 2026-11-08 최신 스냅샷. 범위는 `src/server/{server,media,converter,quota}.js`, `src/shared/{safe-code,segment}.js`, `src/analysis/analyze.js`, `public/{app.js,player.html,index.html}`, 관련 테스트와 데모 흐름이다. 소스 코드는 수정하지 않았다. 핵심 통합테스트 결과는 사용자가 보고한 `41 tests, 41 pass, 0 fail, 0 skip, 4.5s`를 반영했다. 이 환경에서 별도 `npm test` 실행은 loopback `listen EPERM`으로 서버 테스트 14개가 시작되지 않아 재실행하지 않았다. 후속 독립 검증에서 불완전 JSON body의 실제 408 응답과 최신 브라우저 데모 플로우도 확인됐다.

## 판정

현재 확인된 Critical/Important 결함과 남은 검증 항목은 없다. 1차 리뷰 중요항목은 최신 코드에서 수정된 것으로 확인했고, 아래 후속 독립 검증이 408 응답 및 데모 UI 확인 항목을 닫았다.

## 수정 확인

- **오디오 경로와 입력 의존성:** URL은 videoId로 canonical YouTube URL을 만들고 로컬 yt-dlp가 오디오를 받은 뒤 ffmpeg가 선택 구간 PCM을 디코드한다. 업로드와 데모도 같은 DSP 분석 경로를 탄다. helper는 고정 argv와 timeout/byte 제한을 사용하고 `--ignore-config`로 사용자 쿠키 설정을 막는다. 쿠키·로그인·DRM·접근제한 우회는 구현하지 않았다. 분석기는 입력 기반 tempo/onset/pitch에서 코드를 생성한다. 테스트에는 데모 복원, 시간 변경에 따른 결과 변화, 무음·짧은 입력·잡음·사인·speech 사례가 있다. **ETA 및 다양한 실제 음원에 대한 품질 정확도는 제품 품질 검증으로 남는다.**
- **음악 판별의 한계:** 무음/짧은 입력, 잡음성 입력 등은 일부 거절하지만 speech·rap·배경음악/효과음을 확실히 분류한다고 볼 수 없다. UI와 analyzer가 이를 휴리스틱/요약 스케치로 설명한다. 화음·보컬·음색 미지원, 4/4·70~160 BPM 가정도 사용자 안내에 유지해야 한다.
- **30초·하루 무료 10회:** 기본 무료 구간 30초와 quota 10회가 `segment.js` 한 곳의 상수에서 온다. `npm run dev`는 구간을 60초로 늘리지만 UI의 무료 기준은 30초로 따로 표시한다. 데모 구간은 브라우저 `audio.duration`에 의존하지 않고 서버 ffprobe 결과를 config로 사용한다. 변환 pipeline은 reserve→성공 commit, 실패/비음악 release 순서이며 quota token은 예약 날짜/client를 고정해 자정 이후에도 정확히 예약을 반환한다. 사용자는 41개 테스트에 실제 demo duration/Infinity·NaN/Range 경계가 포함됐다고 확인했다.
- **이벤트 밀도와 코드 실행:** safe-code는 mini-notation 이벤트와 패턴 수/체인 길이를 제한하며, `setcps × fast/slow × 이벤트` 기준 패턴당 100/s·전체 300/s 상한을 검증한다. `fast × cps` 경계 회귀 테스트가 있다. 임의 JS는 allowlist validator를 통과하지 않는다. 실행은 `sandbox="allow-scripts"` iframe 안에서 다시 검증 후 Strudel `evaluate()`로 이뤄지며 iframe은 same-origin 권한을 받지 않는다. 부모는 message source를 플레이어 window로 확인하고 정지/무응답 시 iframe을 교체한다. 상한은 코드상 생성 밀도 제한이지 브라우저별 실제 CPU/오디오 리소스 보장은 아니므로 과부하 watchdog은 보조 방어로 취급한다.
- **413/408 body 경로:** 크기 초과/timeout 시 body reader가 수신 listener를 제거하고 `req.resume()`으로 나머지를 흘려보낸다. 15MB 초과 업로드 테스트는 HTTP 413 status를 직접 assert한다. 추가 독립 검증에서는 임시 `createServer`에 `Content-Length: 100`과 실제 body `{`만 보내고 30초 후 HTTP 408 JSON `request_timeout`을 수신했으며 프로세스 exit 0을 확인했다.
- **실패회복·저장/공개:** URL/업로드/데모는 공통 pipeline에서 실패 quota를 반환한다. 결과 수정은 소유자 확인 및 safe-code 검증을 거쳐 새 버전으로 저장하고 기본 비공개다. 공유 토글을 명시한 결과만 public 목록에 표시된다. 공개 화면은 수정 저장을 막고 변환 원본 오디오는 소유자만 가져간다. 테스트는 소유권, 새 버전, public 조회, 오디오 Range와 공개 비노출을 포함한다.
- **Host/Origin/static:** localhost Host allowlist 및 POST Origin 동일성 검사, static root `path.relative` 경계와 MIME allowlist가 있다. 경로 순회, 위조 Host/Origin 차단 회귀 테스트가 포함돼 있다. 서버 bind는 127.0.0.1 전용이다. 단, 브라우저가 Strudel CDN/샘플, YouTube embed, URL helper에 접속하므로 서비스는 **로컬 처리**이지 오프라인 보장은 아니다.
- **최신 UI 상태 및 브라우저 확인:** URL 메타 응답은 요청 소유 객체가 현재 `src`와 동일할 때만 적용한다. 파일 이벤트도 owner identity를 확인하고 데모 길이는 서버 ffprobe 값으로 초기화한다. 사용자가 최신 브라우저에서 데모 기본 종료가 17.4초로 설정되고 변환 성공, 분석기 입력 PCM 실제 재생, 4마디 선택 후 v2 코드 생성까지 확인했다. stale metadata 경합도 최신 코드의 소유 객체 가드로 닫혔다.

## 향후 제품 품질 개선(리뷰 차단 항목 아님)

1. ETA와 서로 다른 장르/곡, speech·rap·음악이 섞인 speech로 분석 품질을 평가한다. 현재 테스트는 실제 곡 전반의 정확도나 음악 판별 혼동행렬을 입증하지 않는다.
2. local-only에서 multi-process quota 일관성, 프로세스 종료 시 results/quota 원자성은 운영 배포 전 다시 설계한다. 현 README는 public 배포 금지, 쿠키 기반 한도 우회 가능을 밝힌다.

## 이전 리뷰 이슈 상태

| 이슈 | 최신 판단 | 근거 |
|---|---|---|
| `fast()` 이후 이벤트/초 상한 미적용 | 수정 확인 | safe-code 최종 밀도 계산, 100/300 상한 및 테스트 |
| oversized body에서 413 전달 전에 소켓 종료 | 수정 확인 | `req.resume()` 처리 및 테스트에서 실제 413 status assert |
| 자정 경계 quota release가 다른 날 예약에 영향 | 수정 확인 | 예약 token에 날짜/client key 고정, 자정·중복 release 테스트 |
| static 경로 traversal / Host / Origin 경계 | 수정 확인 | root-relative 검사 및 보안 회귀 테스트 |
| `src` 교체 후 늦은 URL 메타 응답이 UI 상태 덮어쓰기 | 수정 확인 | 요청 소유 객체 identity 비교 및 file/demo owner guard |
| 408 응답 전달 의미 | 독립 재현 통과 | 실제 HTTP 408 JSON `request_timeout`, exit 0 |
| 0~30초 데모 UI 이슈 | 사용자 브라우저 검증 통과 | 기본 17.4초 설정, 변환 성공, 입력 PCM 재생, 4마디 선택 후 v2 생성 |

## 최종 요약

현재 소스와 사용자가 보고한 41/41 테스트, 별도 408 및 브라우저 검증 범위에서 재현된 Critical/Important 결함이나 남은 구현 확인 항목은 없다. 과거 중요항목은 최신 코드에서 닫혔다. ETA/다양한 오디오의 품질 평가는 제품 품질 개선 과제로 남는다. 수정 요청이나 코드 변경은 하지 않았다.
