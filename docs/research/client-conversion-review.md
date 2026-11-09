# Riffweave 클라이언트 실제 변환 경로 검토

확인일: 2026-11-08. 코드 수정 없이 읽기·공식 웹자료 확인·허용문법 검증 함수 실행만 수행했다. 연구 문서만 작성했다. 구현은 Claude 담당이며 코드가 진행 중이므로 **최종 버전 보안 승인이나 동작 검증 결과가 아니다.**

## 결론

URL 실제변환 목표는 유지할 수 있다. 다만 **YouTube iframe→브라우저 PCM**은 공식 API 경로가 아니다. 개발용 로컬 헬퍼가 공개 URL 음원을 확보한 뒤 브라우저에 PCM을 제공하고, 브라우저 DSP 또는 전사 모델이 입력 의존 음표·시간 정보를 생성하는 구조는 기술적으로 검증할 수 있다. 기술적 성공과 YouTube 약관·음악 권리는 별도 판단이다.

최소 MVP는 `YouTube ID·구간 → 제한된 로컬 헬퍼 → 정확한 구간 PCM → 음악 판별 → 입력 기반 음표·리듬 DSP → 제한 음악 IR → 결정적 Strudel 코드 → 격리 재생`을 권고한다. Basic Pitch·YAMNet은 후속 후보이며 모델 설치가 실제 DSP 경로 검증을 지연시켜서는 안 된다. **30초 입력은 확정 요구이고, 루프 재해석은 아직 미확정 제안**이다.

## 시장 요약

공식 자료에서 vibe-duet의 YouTube/audio 가져오기+Strudel AI 편집, StrudelHub의 AI 코드·버전·공유, Moontide의 텍스트→실시간 Strudel을 확인했다. Klangio·Basic Pitch는 audio→악보/MIDI, Moises·Suno는 연습·오디오 리믹스 대체재다. ‘AI 코드+브라우저 재생+공유’만으로 차별화가 충분하지 않다.

초기 타깃 가설은 코딩 경험이 있는 Strudel 입문자·교육자다. 가치 검증은 구간별 기존 결과 찾기, 코드 이해·수정시간 단축, 자발적 재사용·실제 결제로 해야 한다. 경쟁사 누적 사용자는 Riffweave 시장규모·지불의사를 증명하지 않는다. 상세 비교는 [시장 검토](market-review.md)에 보존한다.

## 1. 검토한 코드와 현재 증거

읽은 초기 스냅샷: `public/app.js`, `public/index.html`, `src/server/server.js`, `src/server/adapters.js`, `src/server/quota.js`, `src/shared/segment.js`, `package.json`, `docs/product-brief.md`. 추가로 생성된 `src/shared/safe-code.js`를 읽고 검증 함수만 실행했다.

| 관찰 | 판단·조치 권고 |
|---|---|
| 초기 `adapters.convert:null`, UI가 서버에 videoId/start/end만 전달 | 초기 스냅샷은 구간 UI이며 실제 음원 분석 없음. 임시 코드·고정 패턴을 성공으로 반환하면 안 됨 |
| 초기 app이 같은 origin `window.evaluate(textarea.value)` 실행 | 공개·사용자 코드가 세션 권한으로 실행 가능. 허용문법과 별도 출처 재생기를 초기버전 전에 적용 |
| 초기 서버는 CSP 헤더를 설정하지 않음 | 앱·분석·재생기의 정책을 분리하고 실제 런타임 아래에서 확인 |
| 파일 기반 quota/results, 프로세스 내 직렬화 | 단일 프로세스 수준만 보장. 다중 프로세스·충돌·파일 손상·원자적 확정은 별도 |
| package에 AGPL 선언, LICENSE/THIRD_PARTY_NOTICES 파일 검색 결과 없음 | 라이선스 전문·실제 배포 의존성/모델/샘플별 고지·소스 제공 경로 확인 필요 |

후속 진행 보고(직접 재현과 구분): t1이 전달한 Claude 보고에 따르면 **프로젝트 로컬 yt-dlp 2026.10.26으로 ETA bestaudio 2.49MiB 다운로드 성공, 156초**. 이는 URL 음원 획득의 기술적 성공 보고이며 30초 정확 절단·브라우저 분석·음표 전사·재생 성공의 증거는 아직 아니다. 이 검토자는 다운로드 파일·로그를 직접 확인하지 않았다. 중복 프로브는 t1 지시로 수행하지 않았다.

직접 로컬 확인 명령: `command -v yt-dlp ffmpeg ffprobe`, `yt-dlp --version`, `ffmpeg -version`. 결과: `/usr/local/bin/yt-dlp` 2026.07.04, ffmpeg/ffprobe 설치, ffmpeg 8.0. Claude의 프로젝트 로컬 버전과 시스템 PATH 버전은 다르므로 재현 로그에 실행파일 경로·버전을 남겨야 한다.

## 2. YouTube iframe과 URL 헬퍼는 다른 경로

**공식 확인:** IFrame Player API는 재생·탐색·볼륨·시간·영상 정보·이벤트를 제공하며 PCM/AudioBuffer 접근 API를 문서화하지 않는다. `YT.Player`는 HTMLMediaElement가 아니다. 다른 출처 iframe 내부 DOM은 동일 출처 정책으로 읽을 수 없고, Web Audio의 MediaElementAudioSourceNode는 CORS 제한 리소스에서 무음 출력을 요구한다. 화면/탭 녹화를 기본 입력으로 우회하는 설계도 권고하지 않는다. [YouTube API](https://developers.google.com/youtube/iframe_api_reference), [동일 출처 정책](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Same-origin_policy), [Web Audio 표준 1.22.4](https://www.w3.org/TR/webaudio-1.0/#MediaElementAudioSourceNode-security)

**로컬 헬퍼 가능성:** yt-dlp 공식 문서는 `--download-sections`의 시간 구간 선택과 ffmpeg 의존성을 설명한다. 최신 YouTube 지원에는 EJS와 지원 JS 런타임도 중요하다. 이것은 브라우저 단독 기능이 아니고 변동 가능한 외부 추출 경로다. [공식 README](https://github.com/yt-dlp/yt-dlp), [EJS 요구](https://github.com/yt-dlp/yt-dlp/wiki/EJS)

개발 헬퍼 권고: loopback 바인딩·명시적 개발 모드·임의 origin 요청 차단, YouTube ID만 받아 canonical URL 재구성, shell 문자열 대신 고정 실행파일+인자 배열, 단일 영상·구간·출력 경로·병렬성·전송량·벽시계 시간 제한, 임시 디렉터리 정리. 사용자 설정 자동 로드를 끄고 로그인 쿠키·브라우저 프로필·DRM·접근제한 우회는 사용하지 않는다. 로그인·연령·지역·권한 오류는 명시적으로 실패 처리한다. 외부 URL·redirect를 그대로 ffmpeg에 전달하는 일반 프록시로 만들지 않는다.

30초는 최종 분석 PCM 길이로도 다시 검사한다. 컨테이너 seek·코덱 priming으로 생기는 경계 오차, 다운로드 전체 길이와 선택구간 길이를 구분한다. ETA 보고의 156초는 네트워크 획득 지연이며 브라우저 추론시간으로 인용하지 않는다.

**정책 구분:** YouTube 약관/API 정책은 다운로드·복제·오디오 분리 등을 제한한다. 공개 링크·사용자 샘플 지정·추출 성공은 라이선스 확보와 동일하지 않다. 따라서 개발 실험의 기술 가능성을 부정하지 않으면서도 외부 서비스 출시는 별도 권한 검토 조건으로 남긴다. [일반 약관](https://www.youtube.com/static?template=terms), [API 정책](https://developers.google.com/youtube/terms/developer-policies)

## 3. 로컬 파일·PCM 분석 경로

로컬 파일은 File→ArrayBuffer→`decodeAudioData`→AudioBuffer로 처리 가능하다. `decodeAudioData`는 완전한 파일 데이터를 요구하고 AudioContext 샘플레이트로 재표본화한다. 압축 파일의 임의 byte 구간만 잘라 디코딩할 수 없다. 파일 크기·디코드 후 전체 길이·채널 수 제한을 먼저 두고, 선택한 PCM 구간만 모델에 넘긴다. 지원 코덱은 브라우저별 실제 디코딩으로 확인한다. [공식 웹 API 설명](https://developer.mozilla.org/en-US/docs/Web/API/BaseAudioContext/decodeAudioData)

권고 전처리: 채널 혼합 규칙 명시 → 선택구간 오프셋 보존 → 분류용 16kHz mono, 전사용 22.05kHz mono 별도 버퍼 → NaN/무음/클리핑 검사. `Float32Array` 자체에는 샘플레이트가 없으므로 메타데이터 계약이 필요하다. 원음은 기본적으로 로컬 처리하고 공개 공유에는 코드·IR·출처·권한 정보만 올리는 안을 우선 검토한다.

계산상 float32 PCM만으로 30초 48kHz stereo는 약 11.52MB, 22.05kHz mono는 약 2.65MB, 16kHz mono는 1.92MB이다(십진 MB). 실제 피크 메모리는 전체 디코드 버퍼·복사본·텐서·GPU 메모리까지 더 크다. ‘선택 30초’만으로 긴 원본 디코드의 메모리 사용이 제한되지는 않는다.

## 4. 모델 후보: 설치·배포·성능·CSP

### Basic Pitch — 실제 노트 전사 후보

Spotify 공식 TypeScript 패키지는 `@spotify/basic-pitch`, Apache-2.0이며 TFJS 의존성이 있다. GraphModel URL을 생성자에 전달하고 frames/onsets/contours를 note events로 후처리한다. **중요: README의 자동 혼합·resample 설명과 달리 현재 inference.ts의 evaluateModel(AudioBuffer)는 mono·22050Hz가 아니면 throw한다.** 호출 전에 명시적으로 전처리하고 선택한 버전에서 확인해야 한다. [저장소](https://github.com/spotify/basic-pitch-ts), [실제 inference 소스](https://raw.githubusercontent.com/spotify/basic-pitch-ts/main/src/inference.ts)

공식 main 파일 표시는 model.json 약 **170KB**, 단일 가중치 shard 약 **725KB**다. 합계 약 895KB는 모델 파일의 표시 크기일 뿐 TFJS·백엔드·앱 전체 다운로드 크기가 아니다. main은 변경 가능하므로 릴리스/commit·파일 hash를 고정한다. [모델 JSON](https://github.com/spotify/basic-pitch-ts/blob/main/model/model.json), [가중치](https://github.com/spotify/basic-pitch-ts/blob/main/model/group1-shard1of1.bin), [의존성](https://github.com/spotify/basic-pitch-ts/blob/main/package.json)

권고 배포: 모델 JSON·manifest 상대경로의 모든 bin을 같은 버전 디렉터리에 self-host, TFJS 단일 버전으로 번들, 필요 백엔드만 포함, 초기 로드·캐시 재사용·404·CORS·오프라인 오류를 표시한다. 단일 악기 우선이며 혼합곡의 악기별 분리·음색 복원을 보장하지 않는다. 실제 30초 브라우저 처리시간은 이번 검토에서 측정하지 않았다.

### YAMNet — 음악 판별 후보

공식 모델은 521개 오디오 이벤트 점수를 출력하며 16kHz mono float32 입력, 약 0.96초 창·0.48초 hop을 사용한다. 단일 top-1이 music인지 여부만으로 전체 구간을 거절하면 말+배경음·랩·무반주·타악기 오판 위험이 있다. Music 및 관련 클래스를 구간별 집계하고 ‘음악/비음악/불확실’을 별도로 처리한다. 점수는 검증 없이 확률로 표시하지 않는다. [TensorFlow 튜토리얼](https://www.tensorflow.org/tutorials/audio/transfer_learning_audio), [YAMNet 예제](https://www.tensorflow.org/hub/tutorials/yamnet)

Python 공식 설치는 numpy/resampy/tensorflow/soundfile/tf-keras와 yamnet.h5이며 Keras 3 비호환 안내가 있다. 이 Python 예제를 브라우저 npm 설치 안내로 오해하면 안 된다. 공식 TFJS 변형이 발표되어 있지만 이번 조사에서는 Hub/Kaggle 모델 endpoint 접근이 실패해 **정확한 TFJS 파일 크기·artifact hash·현재 다운로드 가능성을 미확인**으로 남긴다. 검증되지 않은 `@tensorflow-models/yamnet` 패키지가 있다고 가정하지 않는다. [공식 모델 README](https://raw.githubusercontent.com/tensorflow/models/master/research/audioset/yamnet/README.md), [TFJS 제공 발표](https://blog.tensorflow.org/2021/03/transfer-learning-for-audio-data-with-yamnet.html)

출시 전 실제 artifact 확보·라이선스 보존·TFJS 연산 호환·class map·브라우저 예측 비교·전송 byte 측정이 필요하다. 원본 `.h5`를 그대로 `loadGraphModel`에 넣을 수 없다. 필요한 경우 공식 converter로 model.json+bin을 생성하되 지원 연산과 전처리 동일성을 검증한다. [TFJS 변환 문서](https://www.tensorflow.org/js/guide/conversion)

### 공통 성능·CSP 권고

- 다운로드, 모델 초기화·warm-up, 분류, 전사/DSP, 코드 생성, 첫 소리를 각각 측정한다. cold/warm 캐시·기기·브라우저·백엔드·입력 길이를 기록한다. Python/데스크톱 홍보 속도를 모바일 브라우저 지연으로 대체하지 않는다.
- 분석은 Worker 분리·진행률·취소를 권고한다. AudioBuffer를 그대로 Worker에 넘기기보다 표본 배열과 메타데이터를 전달하고 worker의 백엔드 연산 지원을 확인한다. 텐서 dispose와 반복 실행 메모리 증가도 측정한다.
- 앱에는 가능한 엄격한 script/connect/worker/frame 정책을 두고 분석·재생 예외는 별도 출처로 한정한다. JSON/bin fetch는 connect-src, WASM은 배포 경로/MIME 및 `wasm-unsafe-eval`, Worker는 worker-src, Strudel AudioWorklet은 실제 생성 URL과 정책을 확인한다. **wasm-unsafe-eval은 JS eval 허용과 다르다.** TFJS 버전/백엔드가 JS eval을 요구할 수도 있으므로 ‘엄격 CSP 호환’을 실제 로드 없이 선언하지 않는다. [CSP](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/script-src), [TFJS 관련 공식 저장소 이슈](https://github.com/tensorflow/tfjs/issues/7554)
- WASM 다중 스레드는 COOP/COEP 등 cross-origin isolation이 필요하다. 이는 YouTube iframe·샘플·외부 자원과 충돌할 수 있으므로 처음부터 앱 전체에 강제하지 않는다. 단일 스레드/WASM SIMD 또는 검증된 WebGL부터 비교한다. 각 모델의 backend 지원은 별도 확인한다. [TFJS WASM 공식 문서](https://github.com/tensorflow/tfjs/tree/master/tfjs-backend-wasm)

## 5. 최소 작동 MVP와 실제변환 판정

현재 Claude가 보고한 실제 DSP 구현을 먼저 평가한다. **DSP는 분석 결과로 음높이·시작·길이를 계산할 때 실제 변환이며, 제목·videoId·랜덤 seed로 미리 정한 패턴을 고르는 것은 실제 오디오 전사가 아니다.** BPM·키만 구하고 코드 골격을 고정해도 ‘입력 음표 복원’으로 설명해서는 안 된다.

권장 IR: 입력/선택구간 hash, sample rate, 분석 버전, note pitch/startSeconds/durationSeconds/amplitude/confidence. 초 단위 타이밍과 Strudel cycle 단위 변환을 명시하고 구간 밖 음표를 clamp한다. 비트 추정이 불확실하면 임의의 120BPM·정박으로 조용히 교체하지 않는다. 최초 지원은 명료한 단일 악기/단선율로 제한할 수 있으나 사용자 요구 변경은 별도 합의 대상이다.

| 검증 | 최소 증거·평가 기준 제안(미측정) |
|---|---|
| 실제 음원 획득 | 실행파일·버전·정확한 명령·timeout·exit code·stderr·파일 hash·ffprobe 길이/샘플레이트/채널 기록. ETA 보고를 재현 로그와 연결 |
| 입력 의존성 | 자체 합성 C4/E4, 다른 리듬, 한 옥타브 이동, 동일곡 다른 구간, ETA와 권한 있는 다른 데모를 비교. 결과가 예상 pitch/onset 변화와 대응해야 함 |
| 고정/랜덤 배제 | 같은 PCM 반복 분석은 재현 가능; URL metadata만 변경한 동일 PCM은 같은 음악 분석. 오디오 제거·무음으로 정상 곡 생성 금지 |
| 음악 판별 정직성 | silence·white/pink noise·순수 대화·대화+배경음·랩·타악기·보컬 별도 측정. 저에너지/주기성만으로 ‘음악 확정’ 금지. 불확실 결과는 명시 |
| 전사 정확도 | MIDI 정답으로 렌더한 음원에서 pitch·onset F1(예: ±50ms) 및 길이 오차, 누락/추가음, 옥타브 오류를 측정. 첫 단선율 벤치마크 F1≥0.8을 제안하되 실측 후 지원범위 결정 |
| 재현 대 재해석 | 원곡 재현은 음표·타이밍 유사도, 재해석은 청취 유용성·수정시간을 별도로 평가. ‘틀렸지만 그럴듯함’으로 충실 전사 성공을 대체하지 않음 |
| 브라우저 성능 | 30초 cold/warm 각각 5회 이상, desktop Chrome/Safari와 모바일에서 지연·메모리·취소·첫 소리 기록. 초기 목표 warm p95≤30초/cold≤60초 제안, URL 획득은 별도 집계 |
| 재생·편집 | 입력 길이·BPM 대응, 음표 시작/길이 단위, 종료·재실행·무음·샘플 실패, 비허용 코드 거절, 브라우저 user gesture·AudioContext.resume 확인 |

## 6. 안전 Strudel 임베딩과 재현된 허용문법 문제

Strudel 공식 문서는 iframe·embed·repl을 제공하지만 이를 임의 코드용 보안 sandbox 보장으로 읽으면 안 된다. 재생기는 앱과 별도 출처·가능하면 별도 사이트, 무인증·무비밀 상태로 운영한다. sandbox 최소권한, 외부 샘플/네트워크 allowlist, popup/navigation/form 금지, 메시지 schema·source·origin 검증을 적용한다. 같은 origin iframe에 allow-scripts와 allow-same-origin을 함께 주면 sandbox가 무력화될 수 있다. [Strudel 통합](https://strudel.cc/technical-manual/project-start/), [iframe 보안](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe), [postMessage](https://developer.mozilla.org/en-US/docs/Web/API/Window/postMessage)

**추가 safe-code.js 검토:** 외부 JS 접근을 제한하는 좁은 문법은 개선 방향이지만 `STRING_RE`가 Strudel mini-notation의 의미·확장 비용을 검증하지 않는다. read-only Node 호출로 아래 모두 `ok:true`를 직접 확인했다. 실제 재생·이벤트 확장은 하지 않았다.

```text
$: n("0*999999999")
$: n("[0*999999999]*999999999")
$: n("0").fast(8).fast(8).fast(8).fast(8)
$: n("0").gain("1/0.1")
$: n("0").gain("c")
```

재현 방법: Node ESM에서 `src/shared/safe-code.js`의 `validateStrudelCode`를 import하고 각 문자열을 전달했다. 반환 `playCode`는 원래 반복/체인을 유지하고 `.postgain(0.5)`만 추가한다. 따라서 임의 JS 차단과 **자원 사용량·의미상 유효성 보장**은 별개다. 숫자 정규식으로 추출한 조각을 범위 검사해도 반복계수와 값, 시간 변환의 누적 효과를 구분하지 못한다. `gain("c")`처럼 숫자가 없는 패턴도 통과한다. `gain("1/0.1")`은 mini-notation이므로 JS 나눗셈 10으로 평가된다고 주장하는 것은 아니다.

초기 권고: 문자열은 평면 note/rest 목록 등 실제 필요한 부분집합만, 숫자 method는 숫자리터럴만 허용; 문자열 토큰 수·중첩·체인 길이·누적 fast/slow 상한을 계산한다. 확장 시 mini AST로 반복·복제·폴리포니·cycle당/초당 이벤트·최소 간격을 제한한다. postgain은 동시 음성 합산 peak limiter가 아니므로 master gain/limiter·동시발음·샘플 크기·효과 tail 한도를 별도로 둔다. iframe만으로 CPU 폭주·탭 정지를 보장해 막지 못하므로 복잡도 사전 거절과 watchdog을 병행한다.

## 7. 서버·한도·입력 검토 — 최종 코드에서 재확인

1. **자정 quota 결함(코드 확인):** reserve와 release가 각각 현재 날짜를 계산한다. 전날 예약이 자정 이후 실패하면 전날 슬롯이 남고, 당일 다른 요청이 먼저 예약했다면 그 슬롯을 취소할 수 있다. reserve에서 고정 날짜·예약ID 토큰을 반환하고 토큰으로 한 번만 commit/release해야 한다. 날짜 주입 테스트로 23:59 예약→다음 날 예약→전날 실패 시나리오를 검증한다.
2. **클라이언트 분석의 신뢰 경계:** 브라우저 결과·music=true·코드는 조작 가능하다. 서버 한도는 생성 결과 등록·공유 시점에 원자적으로 적용할 수 있지만 사용자가 로컬에서 공개 모델을 여러 번 돌리는 것은 통제 불가다. ‘일 1회’의 대상이 서버 작업인지 저장인지 명확히 해야 한다. 클라이언트 추론이 서버 검증된 음악 판별이라고 설명하지 않는다.
3. **static 경로:** 초기 코드는 ROOT 전체 prefix와 `includes('..')`를 검사한다. URL dot-segment 정규화가 있으므로 `/shared/../server`만으로 실제 파일 유출이 됐다고 단정하지 않았다. 다만 허용 root를 public/shared 각각으로 고정하고 resolve/relative 경계·인코딩·backslash·symlink를 점검한다. ROOT와 이름이 겹치는 sibling도 prefix만으로 통과하면 안 된다. source/data/model/private 파일 노출 거부를 HTTP로 확인해야 한다.
4. **body·실패처리:** 초기 readJson은 문자 길이 100,000 초과시 req.destroy하지만 error/aborted 처리가 없어 promise가 대기할 수 있다. 바이트 상한·413 응답·읽기 timeout·JSON 객체 schema·null/array/비정상 content-type을 처리한다. 신뢰할 수 없는 code/isMusic 반환도 검증한다.
5. **URL protocol:** parseYouTubeUrl은 host·videoId를 검사하지만 http/https protocol을 검사하지 않는다. 현재 canonical videoId 재구성으로 공격 영향은 낮으나 엄격 입력 계약에 추가한다. 미래 헬퍼가 원문 URL을 shell/HTTP에 그대로 넘기지 않도록 한다.
6. **동시성·공유:** 서버 프로세스 내 Promise queue는 다중 프로세스 원자성·충돌 복구가 아니다. 파일 파싱 실패를 빈 quota/results로 취급하면 손상시 무료횟수 초기화·결과 유실 가능성이 있다. 개발 MVP 범위를 명시하고 배포 시 DB 고유키·idempotency·예약 상태 전이를 사용한다. 수정 코드가 실제 공유 payload에 저장되는지도 최종 버전에서 확인한다.

## 8. 다음 확인과 종료 조건

이번 검토 범위는 문서로 종료한다. 신규 출처·중복 ETA 다운로드·코드 수정은 하지 않는다. Claude 구현 완료 후 별도 요청으로 최종 파일을 다시 읽고 (1) 실제 입력 의존 DSP (2) silence/noise/speech 판별 (3) ETA/다른 데모 차이 (4) 재생 sandbox·문법/자원 한도 (5) 날짜 고정 quota (6) static/body/license를 확인한다.

**현재 승인 수준:** URL 음원 획득은 Claude 성공 보고 존재, 클라이언트 실제 변환·성능·안전성은 미검증. 기술적으로 절대 불가라는 판단도, 초기버전 완성이라는 판단도 하지 않는다.
