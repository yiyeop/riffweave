# Riffweave

오디오의 **선택 구간**(무료 플랜 최대 30초)을 [Strudel](https://strudel.cc/) 라이브코딩 코드로 **요약 변환**하고, 브라우저에서 재생·수정·저장·공유할 수 있는 **로컬 개발용** 서비스입니다. (작업명 — 도메인/상표 미확정)

> **원곡을 재현하는 도구가 아닙니다.** 박자·드럼·베이스·멜로디를 뽑아 만든 스케치이며, 실제 곡에 대한 정확도는 보장하지 않습니다([검증 현황](#검증-현황)).
> **공개 배포용이 아닙니다.** 127.0.0.1에서만 동작하고, 쿠키 기반 식별은 우회할 수 있습니다. 약관·저작권·AGPL 검토는 미완입니다([라이선스·법적 주의](#라이선스법적-주의)).

## 무엇을 할 수 있나

- **입력 3가지**: YouTube URL(로컬 개발 헬퍼) · 내 오디오 파일 업로드(≤15MB) · 직접 합성한 데모 오디오
- **구간 선택**: 시작·종료 시간을 직접 지정(URL의 `t`/`start`/`end` 반영). 음수·역순·음원 길이 초과·최대 길이 초과는 화면과 서버가 모두 차단
- **분석 모드 3가지**: 빠른(기본) / 민감 DSP(실험) / 고품질(Demucs 4-stem + Basic Pitch)
- **편집·재생**: 생성된 Strudel 코드를 직접 수정하고 격리된 재생기에서 재생·정지. 재생 중 코드에서 지금 울리는 음을 하이라이트
- **트랙별 확인(고품질)**: 분리된 실제 stem(vocals/drums/bass/other)을 듣고, 코드의 해당 파트만 음소거해 stem과 코드가 대응하는지 비교
- **루프 구간 선택**: 변환된 구간에서 반복할 마디(1~16마디)만 골라 코드를 다시 생성(재분석·한도 차감 없음)
- **저장·공유**: 수정본을 새 버전(v2, v3…)으로 저장. 기본 비공개이고 소유자가 공개로 전환하면 같은 음원의 "기존 공개 결과"에 노출
- **변환 진행 표시**: 서버가 실제로 수행 중인 단계를 한 줄로 표시(고품질은 음원 분리/노트 추출 단계 포함)

## 최초 실행 준비

> 모델 가중치·내려받은 음원·변환 결과(`data/`)·ML 가상환경(`.tools/`)은 **Git에 포함되지 않습니다.** 저장소를 새로 받았다면 아래를 직접 준비해야 합니다.

| 필요한 것 | 용도 | 준비 방법 |
|---|---|---|
| Node.js 20+ | 서버·테스트 (런타임 npm 의존성 없음) | 설치 후 `node -v` |
| ffmpeg / ffprobe | 모든 변환(구간 자르기·길이 확인) | `brew install ffmpeg` (PATH에 있어야 함, 또는 `FFMPEG_BIN`/`FFPROBE_BIN`) |
| yt-dlp (최신) | **URL 변환에만** 필요 | 아래 1번 |
| arm64 Python 3.12 + ML 패키지 | **고품질 모드에만** 필요 | 아래 2번 |
| 인터넷 | Strudel 재생기(CDN)·드럼 샘플(GitHub) 로드, YouTube, 모델 최초 다운로드 | — |

```bash
# 0) 의존성 설치는 없습니다 (npm install 불필요)
node scripts/make-demo.js            # 데모 오디오 재생성 → public/samples/demo.wav (직접 합성, 저작권 무관)

# 1) URL 변환용 yt-dlp (프로젝트 로컬 가상환경. 오래된 yt-dlp는 YouTube가 403으로 거절할 수 있어 최신 권장)
python3 -m venv .tools/venv && .tools/venv/bin/pip install -U yt-dlp
#    또는 이미 설치된 것을 쓰려면 YTDLP_BIN=/path/to/yt-dlp

# 2) 고품질 모드용 ML 환경 (선택). Apple Silicon(arm64) 네이티브 Python 3.12 필요
brew install python@3.12             # /opt/homebrew/bin/python3.12 (다른 경로면 ML_PYTHON=...)
bash scripts/setup-ml.sh             # .tools/venv-ml 생성 + torch/torchaudio/demucs/soundfile 설치 + 스모크 (로그: .tools/ml-setup.log)
bash scripts/setup-basicpitch.sh     # Basic Pitch를 TensorFlow 없이 ONNX 런타임으로 설치 (로그: .tools/ml-setup-bp.log)

# 3) 실행
npm run dev                          # http://127.0.0.1:4173
```

- **x86_64(Rosetta) Python은 사용하지 마세요.** `/usr/local/bin/python3.*`가 x86_64인 환경이 있으며, ML 환경은 arm64 네이티브 Python으로 만들어야 합니다. 설치 스크립트는 시스템 Python을 바꾸지 않고 `.tools/venv-ml`에만 설치합니다.
- **Demucs 가중치(약 84MB)는 고품질 모드를 처음 실행할 때 Hugging Face(`adefossez/HTDemucs`, safetensors)에서 내려받아** 사용자 홈의 HF 캐시(`~/.cache/huggingface`)에 저장됩니다. 저장소에는 들어가지 않습니다. Basic Pitch 모델(`nmp.onnx`)은 pip 패키지에 포함되어 있습니다.
- ML 환경이 없거나 import가 실패하면 **화면의 "고품질" 선택지가 이유와 함께 비활성화**되고, 서버도 409(`mode_unavailable`)로 거절합니다. 빠른 모드는 ML 없이 항상 동작합니다.
- **Git에서 제외되는 것**(`.gitignore`): `.tools/`(yt-dlp·ML 가상환경·설치 로그), `data/`(저장 결과·한도 기록·분석 오디오·stem), `node_modules/`, `experiments/` 안의 오디오(`*.wav`/`*.flac`)와 `experiments/stems/`. 모델 가중치는 저장소 밖(HF 캐시)에 있습니다.

## 실행 명령

| 명령 | 구간 최대 길이 | `data/` | 용도 |
|---|---|---|---|
| `npm run dev` | 60초 (개발 예외) | **시작할 때마다 초기화** | 개발·시연 (사용자 요청에 따른 기본 동작) |
| `npm run dev:keep` | 60초 (개발 예외) | **보존** | 결과·한도 기록을 유지한 채 재시작 |
| `npm start` | 30초 (무료 플랜 기준) | 보존 | 무료 플랜 규칙 그대로 실행 |
| `npm test` | — | 임시 디렉터리 사용 | 테스트 (54건) |

- 초기화 대상은 `data/quota.json`, `data/results.json`, `data/audio/`, `data/stems/`이며, `RIFFWEAVE_RESET_ON_START=1`일 때만 지웁니다(`dev` 스크립트가 켬).
- **무료 플랜 규칙**은 "구간 최대 30초 + 하루 신규 변환 10회"이고 항상 함께 적용됩니다. 60초는 **개발 모드의 예외**일 뿐 무료 정책이 아닙니다(화면 헤더는 무료 기준 30초를 표시하고, 개발 모드 한도는 별도 문구로 안내). 일일 한도의 **정책 값은 상수 `DAILY_FREE_CONVERSIONS`(= 10, `src/shared/segment.js`) 하나**로 관리하고, 테스트와 화면의 한도 표시도 이 상수를 따릅니다. 환경변수 `DAILY_FREE_LIMIT`는 정책 변경이 아니라 **개발 중 임시로 덮어쓰는 용도**이며(예: `DAILY_FREE_LIMIT=3 npm run dev:keep`), 설정하지 않으면 기본 10입니다. 데모 오디오는 기본적으로 한도를 차감하지 않습니다(구간 길이 규칙은 적용).
- 서버는 **한 번에 1건만 변환**합니다(처리 슬롯). 일일 한도와는 별개이며, 겹치면 `503 server_busy`입니다(한도 차감 없음).

## 분석 모드

| 모드 | 내용 | 비고 |
|---|---|---|
| **빠른**(기본) | 기존 dsp-lite 분석: 템포·박 추정, 드럼 1마디 합의 패턴, 베이스·리드 단음 추적 | 수 초. ML 불필요 |
| **민감 DSP**(실험) | 리드 추적 V2: 음역 C#2~C7 확대, 지속성 필터·중앙값 평활 제거, Viterbi 추적 | 낮은 음·짧은 음 검출은 늘지만 일부 조건에서 오검출도 늘 수 있는 트레이드오프 |
| **고품질** | 원본 **44.1kHz 스테레오**를 Demucs(htdemucs)로 vocals/drums/bass/other **4-stem으로 실제 분리** → 각 stem을 피치 추적 직전에 mono 22.05kHz로 변환 → drums stem으로 박자·드럼, bass stem으로 베이스, **vocals·other stem 각각에서 Basic Pitch(ONNX) 노트로 멜로디**(Basic Pitch를 쓸 수 없으면 DSP V2로 대체) | ETA 30초 기준 약 22~35초(CPU, M2 Pro). 길수록 선형 증가. 비음악이면 분리 전에 걸러냄 |

- 고품질은 코드에 **드럼 / 베이스 / 보컬 멜로디 / 반주 리드**를 파트별 섹션 주석으로 나눠 담고, 결과에 모드·분석기 버전·분석 입력 sha256·stem sha256·Demucs 모델/가중치 해시·Basic Pitch 모델 해시를 저장·표시합니다. 모델 출처·라이선스는 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)와 [`docs/product-brief.md`](docs/product-brief.md) §9에 있습니다.
- Demucs는 `safetensors` 경로로만 가중치를 불러옵니다(pickle 로드 경로 미사용). 기본 장치는 CPU(`DEMUCS_DEVICE=mps`로 바꿀 수 있으나 속도는 CPU 기준으로만 측정했습니다).
- **분리 stem은 "실제 stem"일 때만 보컬/반주로 표기합니다.** 대역 필터로 보컬을 분리했다고 표시하지 않습니다.
- **"변환된 오디오"는 분석기에 들어간 입력 PCM**(구간 트림 + 모노 22.05kHz)이며 Strudel 코드로 다시 합성한 소리가 아닙니다. 코드로 만든 소리는 ▶ 재생으로 듣습니다.

## 재현 명령 (모델·데모·평가)

```bash
node scripts/make-demo.js                 # 데모 오디오 생성 (직접 합성, 110BPM 4/4)
bash scripts/setup-ml.sh                  # Demucs 환경 (arm64 Python 3.12)
bash scripts/setup-basicpitch.sh          # Basic Pitch (ONNX)
npm test                                  # 54건

# 합성 정답 시나리오 벤치 (재평가가 필요할 때만; 정답이 있는 합성 입력 한정)
node scripts/bench-lead.mjs               # 요인별 ablation
node scripts/bench-compare.mjs            # baseline vs V2 (seed 3 / held-out seed)
```

- 실험 기록·재현 스크립트·변경 전 분석기 보존본은 [`experiments/`](experiments/RESULTS.md)에 있습니다(오디오·stem은 Git 제외). 같은 ETA 0~30초 입력의 모드별 비교는 `experiments/compare-eta.mjs`로 다시 만들 수 있습니다.
- Demucs 분리·Basic Pitch POC 스크립트(`scripts/ml/separate.py`, `scripts/ml/basicpitch.py`)는 서버가 호출하는 러너 그대로입니다.

## 검증 현황

**자동 테스트: `npm test` 54건 통과**(실패 0, 건너뜀 0). 주요 내용:
- 구간 검증(30초 경계·음수·역순·길이 초과·Infinity/NaN 길이), URL 파싱, 일일 한도(동시 예약·자정 경계·exactly-once 반환)
- 서버 보안(127.0.0.1/Host/Origin, 경로 순회, 본문 크기·시간 제한, 소유자 권한, stem/오디오 Range), 허용 문법 검증·이벤트/초 상한·음소거·하이라이트 계산
- 분석기(데모 복원, 모드, 무음/잡음/말소리 거절), 모드 검증(400/409), 진행 단계, 루프 선택
- **저장 단계 롤백(오류 주입)**: 변환 성공 후 `오디오 쓰기 → 결과 저장 → 한도 확정` 중 어느 단계가 실패해도 stem 폴더·audio·결과 레코드를 지우고 같은 예약 토큰으로 한도를 반환한 뒤 `500 save_failed`(`quotaRestored`)를 응답합니다. 반환까지 실패하면 `quotaRestored:false`로 알립니다. 결과·한도 JSON은 임시 파일에 쓴 뒤 이름을 바꿔(원자적) 쓰다 끊겨도 기존 기록이 깨지지 않습니다. 오류 주입 테스트 6건이 각각 실제 미차감과 고아 파일 없음을 확인합니다.

**브라우저 수동 확인(Chrome) — 재생·상태·표시 기준**: 데모/업로드/URL 변환 성공, ETA 0~30초 고품질 변환 결과(코드 파트·모드·출처 표시), 4-stem 오디오 로드(재생 길이 등 표시 확인), 보컬만·반주만 코드 음소거 후 재생/정지 상태, 수정·새 버전 저장·공개·다시 열기, 4마디 루프 v2 저장(모드·출처 유지)이 **동작·상태 표시대로 이어지는지**를 확인했습니다. **귀로 듣고 음악적 품질을 평가한 것이 아닙니다**(소리가 원곡과 얼마나 비슷한지, stem 분리가 깨끗한지 등 주관적 품질은 평가하지 않았습니다).

**품질 평가 — 합성 입력과 실제 곡을 구분해서 읽어주세요.**
- **합성 정답 평가(정답 있음)**: 직접 합성한 11개 시나리오(저/중/고음, 강한 반주 위, 약한 음, 빠른 16분음표)에서 리드 추적의 평균 recall/precision은 기준선 68%/69%, 민감 DSP(V2) 81%/76%, Basic Pitch 84%/77%입니다. 낮은 음은 Basic Pitch(94%, 옥타브 오류 0%)가, 빠른 음은 V2(92%)가 강합니다. 이 수치는 튜닝에 쓴 seed가 섞여 있어 **독립 평가가 아닙니다.**
- **별도 검토자의 독립 합성 평가**(보류 seed·음량·쉼표·무음/잡음 변형 132조건, [`experiments/evaluation/dsp-v2-independent.json`](experiments/evaluation/dsp-v2-independent.json)): 기준선 → V2는 macro F1 64.6% → 76.6%(recall 65.8 → 80.5, precision 63.4 → 73.0), 낮은 음 F1 56.4 → 69.7, 빠른 음 F1 51.1 → 79.6, 옥타브 오류 9.2 → 5.0%입니다. **그러나 쉼표(무음) 스텝의 오검출률은 macro 48.4% → 63.9%로 늘었고**(낮은 음 46.6 → 70.5%), 같은 평가의 무음/활동 이진 분류에서는 V2의 recall이 기준선보다 낮았습니다(50.2 → 35.5%). 즉 V2는 F1이 오르는 대신 쉼표 구간에 음을 더 자주 만들어 냅니다(그래서 선택형 "민감" 모드입니다). 이 JSON에는 평가에 쓴 **소스 리비전/해시가 기록되어 있지 않아** 현재 소스와 같은 버전의 결과인지 확인할 수 없고, 이 README 작성 시 재평가도 하지 않았습니다. 모두 합성 입력 기준입니다.
- **실제 곡(정답 없음)**: ETA 같은 실제 곡에는 정답 채보가 없어 **정확도(%)를 주장하지 않습니다.** 검출률·옥타브 분포와 생성 코드·stem 표시의 대응 같은 **수치/표시 기준으로만** 확인했고, 귀로 들어 비교한 **주관적 음악 품질은 평가하지 않았습니다.** "검출률이 늘었다"는 것이 "정확해졌다"는 뜻은 아니며, 합성 평가의 수치가 실제 곡의 품질을 보장하지 않습니다.
- 위 합성 평가는 동일한 음색·반주 구성의 합성 음악이라 현실의 보컬·믹스·효과음과 다릅니다. 자세한 표와 해석은 [`docs/product-brief.md`](docs/product-brief.md) §10, 독립 검토 문서는 [`docs/research/`](docs/research/)에 있습니다.

## 알려진 한계

- **원곡 재현이 아님**: 템포·드럼 1마디 패턴·베이스/리드 단음 위주의 요약입니다. 4/4 박과 70~160BPM을 가정하고, 마디 시작(다운비트)은 킥/스네어 분포로 추정하는 휴리스틱입니다. 가사·화음 진행·음색은 분석하지 않습니다.
  - **빠른/민감 모드는 보컬을 따로 분리하지 않습니다**(믹스에서 한 성부를 추적). 보컬·반주를 구분한 멜로디는 **고품질 모드(실제 stem 분리)에서만** 제공되며, 그마저 가사·화음·음색은 다루지 않습니다.
- **분리는 완벽하지 않습니다**: 보컬↔반주 누출이 있을 수 있고 악기별 완전 분리를 보장하지 않습니다.
- **Basic Pitch 멜로디 선택은 "스텝마다 가장 신뢰도 높은 노트 하나"**라 다성 음악에서는 선율이 아닐 수 있고, 빠른 16분음표급 짧은 음에 약합니다.
- **드럼**: 킥과 같은 시점의 스네어/클랩은 킥 클릭과 구분하기 어려워 놓칠 수 있고, 약한 고스트 킥은 누락될 수 있습니다. 하이햇은 단일 패턴으로 단순화됩니다. 템포·킥/스네어 보정은 모든 모드가 쓰는 공통 리듬 분석에 있어 빠른 모드에도 영향을 줍니다.
- **음악 판별은 휴리스틱**입니다. 무음·짧은 입력·백색잡음은 자동 테스트에서 거절되고 말소리 샘플(macOS `say`)도 거절되지만, 일반적인 말소리·효과음·랩 구분은 보장하지 않습니다. 또한 **합성 순수 사인파(440Hz 등)를 직접 넣어 보면 음악으로 판정됩니다**(수동 확인). 자동 테스트는 사인파의 거절을 단언하지 않으며(테스트 이름의 "단순 사인은 음악 아님"은 실제로는 단언되지 않는 항목입니다), 이 동작은 알려진 한계입니다. 비음악으로 판정되면 변환하지 않고 한도를 차감하지 않습니다.
- **8비트**: 분석 입력을 8비트로 양자화해도 검출 지표가 개선되지 않아 분석은 **원본 PCM**을 씁니다. 추출 이후 8비트(square/triangle) 음색으로 합성해 미리듣는 옵션은 **UI로 구현하지 않았습니다**(현재 코드의 반주 리드가 square 음색일 뿐 8비트 비트크러시 옵션은 없음).
- **재생**: Strudel은 CDN(`@strudel/web` 1.3.0)과 GitHub 드럼 샘플을 사용하므로 인터넷이 필요합니다. 음량은 패턴마다 `postgain(0.5)`로 제한하지만 동시 이벤트 합산 limiter는 아니고, 실제 렌더 CPU 부하는 측정하지 않았습니다. 코드의 이벤트 밀도는 정적 계산(패턴당 100/초·전체 300/초)으로만 제한합니다.
- **식별·저장**: 쿠키 기반이라 우회할 수 있고(실서비스는 로그인 필요), 파일 저장·단일 프로세스라 다중 인스턴스나 장애 복구는 고려하지 않았습니다.
- **미구현·미확정**: 루프의 음악적 재해석(변주 등), 유료 플랜 정책, 브라우저 내 ML(TFJS) 경로, MPS 가속 속도 측정.

## 보안·안전 (로컬 개발 전제)

- 서버는 **127.0.0.1에만 바인딩**하고 Host 허용목록(DNS rebinding 방어)과 POST Origin 검사를 합니다. 외부 프로세스는 셸 없이 인자 배열로만 호출하고, videoId(11자)로 `youtube.com` URL을 재구성하며, 타임아웃·크기 제한·임시 폴더 정리를 적용합니다.
- 사용자·공개 코드는 **허용 문법 검증기**(`src/shared/safe-code.js`)를 통과한 것만 격리된 `sandbox="allow-scripts"` iframe(opaque origin)에서 재생합니다(평면 미니표기만, 숫자 메서드는 리터럴만, 체인·패턴 수·이벤트 밀도 상한). 재생기가 멈추면 iframe을 교체해 강제 종료합니다.
- stem·분석 오디오는 **결과 소유자만** 받을 수 있고(UUID + allowlist), 공개/공유 대상이 아닙니다.

## 라이선스·법적 주의

- **이 프로젝트: AGPL-3.0-or-later**([`LICENSE`](LICENSE)). Strudel이 AGPL-3.0입니다. **AGPL 의무의 범위는 법률 검토가 끝나지 않았습니다.** 서드파티 목록은 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)에 있습니다.
- **YouTube 경로는 로컬 개발·기술 검증용**입니다. `yt-dlp`로 공개 영상의 오디오를 받아 선택 구간만 분석하며, 쿠키·로그인·DRM·접근 제한 우회는 하지 않습니다(막히면 403 등 오류와 함께 파일 업로드를 안내). **YouTube 약관·음원 저작권 검토는 미완**이고, 샘플 링크는 입력 예시일 뿐 음원 이용 권한을 뜻하지 않습니다.
- **Demucs 가중치의 라이선스는 Hugging Face 모델 카드에서 확인하지 못했습니다**(미확인). 코드는 MIT, Basic Pitch는 Apache-2.0으로 기록되어 있습니다.
- 내려받은 음원·stem·분석 PCM은 `data/`에만 저장되며(`npm run dev` 재시작 시 삭제) Git에 올리지 않습니다. 공개 저장소에 모델 가중치·음원·`data/`를 포함하지 마세요.

## 환경변수

| 변수 | 기본값 | 설명 |
|---|---|---|
| `PORT` | `4173` | 서버 포트 (바인딩은 항상 127.0.0.1) |
| `RIFFWEAVE_MAX_SECONDS` | `30` (`dev`/`dev:keep`은 60) | 구간 최대 길이(상한 120) |
| `RIFFWEAVE_RESET_ON_START` | 미설정 (`dev`만 1) | 1이면 시작 시 `data/` 초기화 |
| `DAILY_FREE_LIMIT` | 미설정 → 상수 `DAILY_FREE_CONVERSIONS`(10) | 일일 신규 변환 횟수를 **개발 중 임시로** 덮어씀 |
| `YTDLP_BIN` | `.tools/venv/bin/yt-dlp` → `yt-dlp` | yt-dlp 경로 |
| `FFMPEG_BIN` / `FFPROBE_BIN` | `ffmpeg` / `ffprobe` | ffmpeg 경로 |
| `ML_PYTHON` | `.tools/venv-ml/bin/python` | 고품질 모드 Python (설치 스크립트는 `ML_PYTHON`으로 기반 Python도 지정 가능, 기본 `/opt/homebrew/bin/python3.12`) |
| `DEMUCS_DEVICE` | `cpu` | Demucs 장치 (`mps` 가능, 미벤치) |

## 저장소 구조

```
src/shared/      구간 검증(segment), 허용 문법 검증·정렬·하이라이트(safe-code) — 프론트·서버·재생기 공용
src/analysis/    분석기(템포·드럼·베이스·리드 추적, Basic Pitch 노트 → 선율, 코드 생성)
src/server/      HTTP 서버, 변환 파이프라인·한도(quota), 로컬 헬퍼(yt-dlp/ffmpeg), ML 연동(Demucs/Basic Pitch 러너 호출)
scripts/         데모 생성, 벤치, ML 설치(setup-ml.sh, setup-basicpitch.sh), scripts/ml/ Python 러너
public/          화면(index.html, app.js), 격리 재생기(player.html), 데모 오디오
test/            node:test 54건 (+ 합성 정답 생성 helper)
docs/            기획서(product-brief.md), 독립 검토(research/)
experiments/     측정 기록·재현 스크립트·변경 전 분석기 보존본 (오디오·stem은 Git 제외)
```

## 문제 해결

- **"고품질" 선택지가 비활성**: 화면의 사유 문구를 확인하세요(대부분 `.tools/venv-ml` 없음 또는 x86_64 Python). `bash scripts/setup-ml.sh`를 arm64 Python 3.12로 다시 실행합니다.
- **URL 변환이 403/거절**: yt-dlp를 최신으로(`.tools/venv/bin/pip install -U yt-dlp`). 로그인·연령 확인이 필요한 영상은 처리하지 않으니 파일 업로드를 쓰세요.
- **드럼 소리가 안 남**: 재생 시 드럼 샘플을 GitHub에서 받습니다. 처음에는 몇 초 걸리며 오프라인이면 신스 파트만 들립니다.
- **재시작 후 결과가 사라짐**: `npm run dev`는 시작할 때 `data/`를 초기화합니다. 유지하려면 `npm run dev:keep`을 쓰세요.
- **`503 server_busy`**: 다른 변환이 진행 중입니다. 끝난 뒤 다시 시도하세요.

## 문서

- 기획·구현 범위·측정 기록·한계: [`docs/product-brief.md`](docs/product-brief.md) (§9 분석 모드·모델 출처, §10 측정 기록)
- 실험 기록: [`experiments/RESULTS.md`](experiments/RESULTS.md) · 서드파티·모델: [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)
- 독립 검토: [`docs/research/`](docs/research/)
