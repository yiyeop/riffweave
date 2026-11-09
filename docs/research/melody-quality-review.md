# 리드 음 누락 개선 기술검토

확인일: 2026-11-08. 범위: 현재 DSP 리드 추출 원인, 후보 개선경로와 로컬 실행환경. 읽기 전용 검토이며 코드·의존성·모델 설치/다운로드를 하지 않았다. 실제 구현은 Claude가 담당하고, 구현 후 같은 평가를 독립 재검증한다. 모델 크기/성능이 공식 문서에 명시되지 않은 경우 추정치로 메우지 않았다.

## 현재 DSP 경로에서 낮은 리드가 빠지는 이유

`src/analysis/analyze.js`의 현 버전은 lead 음을 MIDI 48–84(C3–C6, 약 130.81–1046.50 Hz)에서만 찾는다. 저음역 리드 fundamental이 이 범위 아래면 후보 음 자체가 없다. 후보별 1~6배음 salience를 세 프레임의 bin별 최솟값으로 만들고, 평균 대비 salience가 `LEAD_MIN_CONF=4.0` 이상일 때만 살린다. 프레임별 추정 결과에 이웃값 기반 median 정리도 적용한다.

초기 정적 가설은 mix RMS gate를 주요 원인으로 보았다. 다만 Claude가 같은 벤치 실행에서 보고한 추가 분해 측정은 **gate만으로 설명할 수 없고 salience/지속성 필터가 더 큰 기여를 할 수 있음**을 가리킨다. 보고된 수치를 단위·분모 확인 없이 퍼센트나 ETA 정확도로 해석하지 않는다.

| 실험(Claude 제공) | 보고값 | 해석 한계 |
|---|---:|---|
| 합성 baseline 11개 | `68/69` recall/precision | 고정 seed 3 합성 데이터셋 지표. 단위와 분모는 bench 산출 정의를 확인할 것 |
| minimum 필터 제거 | `76/77` | 같은 합성 데이터 기준. recall 개선과 함께 무음/잡음 오검출을 별도 검사해야 함 |
| median 필터 제거 | `74/75` | 같은 합성 데이터 기준. 시간적 튐/짧은 잘못된 음이 늘 수 있음 |
| confidence threshold 2.5 | `73/66`, 무음 오검출 `100%` | 민감도만 낮춰 문턱을 완화하는 방식은 안전한 해결책이 아님. 무음 결과의 분모·오검출 정의를 함께 기록할 것 |
| ETA 48–59 후보음 | confidence 통과 `40%` |
| ETA 60–71 후보음 | confidence 통과 `70%` |
| ETA | RMS gate 영향 `6%` | gate 때문에 탈락한 비율이라는 Claude 보고. salience/마스킹 문제의 비중이 더 큰 것으로 측정됨 |

위는 프로젝트 측 제공 측정값이지 이 검토자가 다시 돌려 확인한 결과가 아니다. 합성셋 결과는 ETA에 대한 정답 성능을 뜻하지 않는다. 특히 ETA에는 프레임별 ground-truth 음표 라벨이 제공되지 않았으므로 “40%/70% 통과율”을 precision/recall이나 원곡 정확도로 부르면 안 된다.

### 재현 가능한 숫자 가설

- hard range 하한은 MIDI 48=C3≈130.81 Hz다. 예를 들어 110 Hz는 MIDI 45(A2)이므로 현재 lead 후보 집합에 없고, 출력 리드로 검출될 수 없다. YIN의 lead 진단 경로는 200 Hz 하한이라 더 제한적이며, 그 경로는 음악 판별 지표용이지 출력 멜로디 생성기는 아니다.
- 현재 원본 오디오 gate는 각 중심의 2048-sample RMS를 전체 구간 RMS의 0.15와 비교한다. 비율 0.15는 진폭 기준 약 −16.48 dB다. 예를 들어 전체 RMS 0.20이면 기준은 0.030, local RMS 0.029인 리드 구간은 이 검사에서 탈락한다. Claude의 ETA 분해에서는 이 gate 영향이 6%로 보고됐으므로 우선 해결책으로 단독 완화하지 않는다.
- sample rate 22,050 Hz에서 4096-sample Hann FFT 창은 약 185.76 ms다. 창 중심 이동 1024 sample은 약 46.44 ms이고, 중심을 `c−1024`, `c`, `c+1024`로 둔 세 창의 기하학적 공통 overlap는 2048 sample, 약 92.88 ms다. 실제 Hann 창 누설 및 `min()`의 효과는 신호/주파수별이므로 이 숫자는 공통 시간 지지영역 계산이며, 92.88 ms 미만 음표가 반드시 0이 된다는 보장은 아니다.
- 보고된 135 BPM에서 16분음표 간격은 `60/135/4≈0.11111 s`다. 기존 median 후처리는 raw 추정이 한 grid에서만 유효하고 양옆이 null인 경우 그 음을 버린다. 따라서 짧은 passing note 회귀검사를 반드시 둔다.

## 권고 경로

Claude가 DSP V2의 저음 recall 개선과 약음 precision 하락 tradeoff를 보고했고, whitening + Viterbi/음역 변경을 튜닝 중이다. 후속 지시에 따라 고품질의 실제 Demucs 4-stem 분리 경로를 우선한다. 무한 파라미터 sweep을 피하고 각 변경의 가설·근거·precision/recall tradeoff를 짧게 기록한 뒤 동결해야 한다.

1. **실제 stem 경로 우선:** 로컬 Demucs 4-stem(`vocals`, `drums`, `bass`, `other`)을 실제 추출하고 내용별로 검증한다. 파일명/stem label만 보고 분리 성공으로 판단하지 않는다. vocals에 vocal energy, drums에 transient, bass에 저역, other에 나머지 반주가 주로 가는지 waveform/spectral evidence와 청취로 확인하고, stem들의 합이 원본을 근사 복원하는지도 비교한다. Demucs는 기타/건반을 별도 stem으로 분리하지 않으며 `other`에는 반주와 잔류 누화가 남는다.
2. **분리 후 음정:** `vocals`와 `other`에는 polyphonic Basic Pitch를 적용하고 `bass`는 기존 YIN 또는 Basic Pitch를 병렬 평가한다. 후보마다 stem 출처와 confidence를 보존해 병합한다. 각 변경은 사전 가설/근거와 저음 recall 개선 대 약음 precision 손실을 기록한다. 설명 가능한 sweep 한 번 후 파라미터를 동결하고 성능에 맞춰 계속 임계치를 움직이지 않는다.
3. **무음/잡음 방어:** threshold를 낮추는 것만으로 해결하지 않는다. 분리 후의 silence/noise FP, residual bleed가 만든 잘못된 음표를 같은 평가 테이블에서 확인한다.

### 로컬 환경 및 배포 가능성

초기 읽기 전용 확인 당시 개발 Mac은 arm64, Apple M2 Pro, macOS 26.3.1, system Python 3.14.6, 프로젝트 `.tools/venv` Python 3.14.6, FFmpeg 8.0이었다. 당시 두 Python 환경에 `torch`, `demucs`, `basic_pitch`가 없어 이 검토자는 설치/다운로드하지 않았다. 이후 Claude가 arm64용 torch/Demucs를 설치하고 ETA 30초 `htdemucs` CPU 4-stem 실행을 약 22초에 성공했다고 보고했다. 사용한 safetensors 모델은 84 MB로 기록됐다. 이 수치는 Claude 실행 보고이지 이 검토자가 재측정한 값은 아니다. Basic Pitch 설치는 실패했고, 현재 Demucs + 각 stem의 DSP V2 통합을 진행 중이라고 전달받았다. 중복 설치/다운로드는 하지 않는다.

- **Basic Pitch:** 공식 README는 macOS를 지원하고 CoreML 변환 모델을 포함한다고 하지만, Mac M1 하드웨어는 Python 3.10만 지원한다고 명시한다(일반 호환 목록은 Python 3.7–3.11). 현재 Python 3.14는 공식 명시 범위 밖이다. 따라서 구현 담당자가 설치 시 별도 Python 3.10 환경을 택하고 CoreML 런타임 의존성과 실행을 직접 확인하는 편이 재현성이 높다. Basic Pitch는 polyphonic note transcription/multipitch를 지원하고 Apache-2.0 라이선스를 명시한다. “lightweight”라는 설명은 있지만 공식 README/pyproject에서 현재 설치 묶음 또는 런타임 weight의 정확한 총 다운로드 byte 수는 확인하지 못했다. [공식 README](https://github.com/spotify/basic-pitch), [공식 pyproject](https://github.com/spotify/basic-pitch/blob/main/pyproject.toml), [공식 LICENSE](https://github.com/spotify/basic-pitch/blob/main/LICENSE)
- **Demucs:** 공식 README는 최소 Python 3.8, `htdemucs` 기본 4-stem, 44.1 kHz stereo WAV 출력, 7.8초 이하 Hybrid Transformer segment 제한을 기술한다. 기본 출력은 int16이며 `--float32` 또는 `--int24` 옵션을 제공한다. 저장소는 2025-01-01 archive/readonly 상태다. repo는 MIT 라이선스라고 명시한다. macOS 공식 안내는 CPU 실행을 안내한다. 공식 README의 성능 설명은 CPU에서 track 길이의 약 1.5배 처리시간이지만 Claude는 ETA 30초 `htdemucs` CPU 분리가 약 22초였다고 보고했다. 이 실행 보고가 일반적인 SLA를 보장하지는 않으며 decode/분석/save 등은 별도 계측해야 한다. 공식 문서에서 weight byte를 특정하지 않지만, 사용한 safetensors가 84 MB였다는 Claude 실측 보고를 구분해 기록한다. [공식 README](https://github.com/facebookresearch/demucs), [공식 macOS 안내](https://github.com/facebookresearch/demucs/blob/main/docs/mac.md), [공식 LICENSE](https://github.com/facebookresearch/demucs/blob/main/LICENSE)
- **PyTorch MPS:** PyTorch 공식 MPS 문서는 macOS GPU backend와 runtime availability check를 설명한다. Apple Silicon과 macOS 26은 문서에 적힌 macOS 14+ 조건을 만족하는 편이지만, 설치된 torch가 없고 공식 Demucs macOS 경로는 CPU 실행을 제시한다. 따라서 M2 Pro면 Demucs MPS가 바로 동작하거나 빨라진다고 단정하지 않는다. MPS capability는 기술적 가능성이고 실제 app/device 지원은 설치 후 확인 대상이다. [PyTorch MPS 문서](https://docs.pytorch.org/docs/stable/notes/mps.html)

### 8-bit 오디오와 모델 양자화는 구분

현재 converter는 분석 PCM을 float32로 만들므로, 8-bit는 현 코드의 제약이 아니다. 8-bit WAV 전처리(혼합 오디오를 모델에 넣기 전 양자화)는 작은 리드 성분에 양자화 오차를 먼저 섞어 분리 모델의 입력을 변형한다. 반대로 Demucs 추출 후 각 stem을 8-bit로 내보내 합성/분석하면 모델 추론 자체는 고정하고 stem 출력만 양자화한다. 두 경로는 영향 구간과 원인이 달라 별도 실험해야 한다.

signed 8-bit PCM의 정규화 단계를 대략 `1/127≈0.00787`로 보면, full-scale sine의 이상적 양자화 SNR은 약 `6.02×8+1.76≈49.9 dB`다. 이는 저음량 구간에서 충분한 해상도를 보장한다는 뜻이 아니다. 먼저 float32/24-bit stem에서 정답 점수를 만들고, 입력만 8-bit화한 조건과 분리 뒤 stem을 8-bit화한 조건을 독립 비교한다. Demucs 공식 CLI는 float32/24-bit 출력을 지원한다. 모델 weight/activation을 int8로 양자화하는 ML quantization도 PCM 파일을 8-bit로 저장하는 것과 별개다.

## 구현 후 독립 회귀평가 계획

고정 `bench-lead.mjs` seed 3 결과만 재현하는지 확인하는 것은 부족하다. Claude는 seed 7/19/41로 이미 튜닝 중이므로 이들은 독립 holdout으로 쓰지 않는다. 코드와 파라미터가 동결된 뒤 독립 검토자가 별도 seed를 선택하고 평가 전 그 값을 Claude에게 공유하지 않는다. 음량 및 휴지 길이 변형도 포함한다. 실음원 테스트와 synthetic 테스트 결과를 섞어 한 성능 숫자로 표시하지 않는다.

| 평가 축 | 방법/기록할 항목 |
|---|---|
| 음표 precision/recall | 입력 정답 note event와 predicted event를 pitch/onset 기준으로 매칭. onset 허용오차(예: ±50 ms)는 사전에 고정해 명시. TP/FP/FN, precision, recall, F1을 각각 출력 |
| 옥타브 오류 | 정답과 12-semitone 차이를 exact-pitch hit으로 세지 않고 octave-confusion 별도 건수/비율로 기록. lower/higher octave 방향도 분리 |
| 원인분해 | threshold, whitening, window-min, median/Viterbi, register range를 한 번에 하나씩 ablate. raw candidate → gate → salience → temporal decoder 단계별 TP/FP/FN을 저장 |
| 정적·잡음 회귀 | 무음, 디지털 silence, 낮은 레벨 hum, white/pink noise, 간헐 transient에서 생성 note 수 및 음악 오검출 수 기록. 음량 낮추기만으로 FP가 급증하지 않는지 확인 |
| 변형 일반화 | 구현 파라미터 동결 뒤 검토자가 비공개로 고른 held-out seeds, 서로 다른 음량, 동일 음표의 휴지 길이 변형. seed 3, 7, 19, 41은 튜닝/기존 개발 데이터로 취급 |
| 혼합 오디오 및 실제 분리 확인 | vocal+accompaniment, 낮은 melody 대 큰 drums/bass, low-register melody, 짧은 passing note. 원본 mix, Demucs 실제 stems, stem별 DSP 및 병합을 비교. stem별 대역·transient 지표와 청취로 vocals/drums/bass/other 실내용물 분리를 확인하고 누화/원본 재합산도 비교 |
| 처리비용 | 모델 cold-start/download bytes(공식 미공개이므로 실측), warm/cold 30초 separator·transcriber·전체 wall time, RAM/CPU/MPS device 실제 사용을 나눠 기록 |

기본 허용 조건은 held-out recall이 개선되면서 precision과 silence/noise false-positive가 허용선 안에 있고 octave errors가 따로 감소/통제되는 것이다. 단일 synthetic score 상승만으로 ETA 정확도를 주장하지 않는다. 혼합 실곡은 허가된 소스와 수동/확정 ground truth가 있는 짧은 발췌로 따로 평가한다.

## 동결 구현 검토 결과 (2026-11-09)

검토 범위는 `src/server/{ml,converter,server}.js`, `scripts/ml/*.py`, `src/analysis/analyze.js`, `src/shared/safe-code.js`, `public/app.js`, `public/player.html`이다. 읽기 전용 검토이며 코드/서버/모델을 수정·재시작·재실행하지 않았다. 개발 서버 PID 55565는 그대로 두었다. 사용자는 CUA 브라우저에서 ETA 30초 고품질 변환, 4개 stem의 브라우저 재생 동작, 보컬/반주 코드 음소거 재생·정지, 4마디 v2 저장 및 출처 유지를 확인했고 `npm test` 48/48 통과를 보고했다. 이는 버튼·재생 상태·오디오 indicator의 동작 검증이며 귀로 평가한 주관적 품질검증은 아니다.

### 저장 단계 Important 수정 재리뷰 (2026-11-09)

기존 Important는 **해소됨**으로 판단한다. `src/server/server.js`의 저장 단계가 audio 쓰기 → 원자적 results 저장 → quota commit 순서로 try/catch 안에 있고, 중간 실패 시 동일 예약 토큰 release, stem/audio 삭제, 이미 저장한 결과 레코드 제거를 시도한 뒤 `500 save_failed`와 `quotaRestored`를 응답한다. quota release도 실패하면 `quotaRestored:false`로 상태를 과장하지 않는다. `src/server/quota.js`와 results 저장 모두 임시 파일 작성 후 rename을 사용한다. reserve 실패는 작업 전 `quota_unavailable`로 거절한다.

오류주입 회귀는 results 경로가 디렉터리인 경우, audio 경로가 파일인 경우, commit 실패, commit 및 release 동시 실패, 실패 직후 처리 슬롯 반환, 정상 저장에서 임시 파일·열린 토큰이 남지 않는 경우를 포함한다. 사용자는 최신 `npm test` 54/54 통과(실패/skip 없음)를 보고했고, 실제 ETA 30초 quality 저장도 26초에 성공, audio와 네 stem 생성, open token 0, 기존 19개 결과 보존을 확인했다고 보고했다. 이 검토자는 시험을 중복 실행하지 않았다.

실패 경로는 저장소 손상·권한 오류 등으로 rollback 작업 자체가 실패할 가능성을 고려해 cleanup/release 보조 실패를 잡고 응답한다. quota 복구가 확인되지 않을 때 `quotaRestored:false`가 이를 명시한다. 현재 재현된 오류주입과 보고된 실제 저장 검증에서 기존 Important를 다시 열 근거는 없다.

### 검토 통과/관찰

- quota 예약 토큰은 예약 시 날짜와 client key를 고정하며 `release()`는 open token을 삭제한 뒤 한 번만 차감 복구한다. 자정 경계의 종전 문제는 현재 구현에서 해결되어 있다.
- 모드 allowlist는 잘못된 모드를 400, quality 실행불가를 quota 예약 전 409로 처리한다. 변환 실패·비음악·코드 검증 실패에서 release와 stem cleanup 경로가 있다. 실패 경로에서 저장 단계까지 cleanup이 일관되게 적용되는지는 위 Important로 남긴다.
- `/api/stem` 경로는 UUID 및 고정 stem 이름 4개만 허용하고 `results.json`의 audioId와 owner 일치 및 quality stem 보유를 확인한다. 공개 조회 DTO에는 owner/분석 배열을 감추고, 공개 결과 UI에서 stem 재생 버튼을 노출하지 않는다. 원본 분석 오디오도 소유자 검사 대상이다. Range 응답도 지원한다.
- 서버 자식 프로세스는 shell 문자열 대신 `execFile` argv와 timeout을 사용한다. 입력은 YouTube videoId를 다시 검증해 고정 호스트 URL로 조립한다. 제한된 static MIME과 `path.relative()`로 실제 경로 경계를 검사한다. 로컬 호스트/POST Origin 검사가 있다.
- 재생기는 `sandbox="allow-scripts"` opaque-origin iframe 안에서만 실행되고 사용자 코드를 공용 `validateStrudelCode()`로 검증한 다음 Strudel `evaluate()`에 전달한다. 검증기는 임의 JS와 `* / ! @` 반복/속도 미니표기, 숫자 패턴 인자를 허용하지 않고 대괄호 그룹은 2단계까지만 허용하며 패턴/체인/코드 길이·이벤트 밀도를 제한한다. iframe 메시지는 부모 source를 확인한다.
- 변경된 tempo 정밀탐색·2배 템포 guard·kick/snare 분류는 휴리스틱이다. 문서상 70–160 BPM 및 4/4/다운비트 추정 한계가 여전히 적용된다. 악기별 드럼 분리나 정확한 BPM 보장은 아니다.
- `basicpitch.py`는 스테레오/샘플레이트를 `predict()` 경로에 맡기고 실제 `soundfile.info()`의 입력 채널·레이트·시간을 진단으로 기록한다. 다만 `last_note_end`는 시작 시각순 마지막 이벤트의 종료값이지 전체 이벤트의 `max(end)`가 아니며, `model_window_seconds=2.0`, `approx_windows`는 고정 가정이다. 실제 추론 시간축 검증 자료와 혼동하지 않도록 이 두 진단값은 정답 검증에 사용하지 말아야 한다. Basic Pitch는 매 시점 confidence가 가장 높은 음 하나를 선택하므로 다성 악곡의 melody라고 단정할 수 없다.
- Demucs 가중치 provenance는 결과에 해시·바이트·repo를 보존하지만 공식 가중치 라이선스 확인은 여전히 미완이다. 별도 설치/추출은 하지 않았다. 브라우저에서 각 stem의 재생 동작은 확인됐으나, 실제 누화·음색·선율 정확도에 대한 귀로 하는 청취 평가는 수행하지 않았다. 이번 턴에 원본 대비 재합산 오차나 stem 누출의 독립 수치 평가도 수행하지 않았다.

### 독립 평가 자료와 제한

`experiments/evaluation/dsp-v2-independent.json`에는 seeds 127/509/2027, 11개 합성 시나리오, 음량 배율 0.1/0.4/1, 휴지확률 변형 및 무음/잡음 케이스로 저장된 이전 독립 평가가 있다. 기록된 baseline 대비 V2 macro는 R/P/F1 `65.8/63.4/64.6 → 80.5/73.0/76.6`, octave error `9.2% → 5.0%`; 저음 macro F1은 `56.4 → 69.7`, 빠른음 F1은 `51.1 → 79.6`이다. 합성 정답 데이터의 프레임 단위 지표이며 실곡 ETA 정확도가 아니다. V2는 이 기록에서 휴지 스텝 false-positive 비율이 baseline보다 높아(약 63.9% 대 48.4%) recall 증가와 함께 쉼표 과검출 위험이 남았다. seed는 사용자가 앞서 제외한 3/7/19/41과 겹치지 않는다. JSON에 기록된 V2 파라미터는 현재 `LEAD_V2` 기본값과 일치하지만, 소스 commit/hash나 analyzer revision이 없어 전체 분석 코드까지 동일한 동결 버전으로 생성됐는지는 확인할 수 없다. 따라서 해당 지표를 최신 통합 V2의 재현 결과라고 간주하지 않는다.

사용자 최신 지시에 따라 이번 턴에는 새 합성 분석이나 Basic Pitch/Demucs 실행을 하지 않았다. 그러므로 위 JSON은 이번 동결 커밋의 재실행 증거가 아니며 Basic Pitch를 같은 held-out 입력에서 비교한 독립 P/R/F1 결과도 없다. 사용자 제공 seed3 튜닝 수치와 ETA 검출률을 독립 지표처럼 합치지 않는다. 코드 동결 이후 다음 품질 평가 때 새 비공개 seed로 세 추적기를 같은 샘플에 실행하고, 오디오 재합산/누출 측정을 별도 기록해야 한다.

## 후속 확인

1. 저장 단계 rollback 및 예약 복구 Important는 수정·회귀 결과 검토를 마쳤다. 이 수정 경로에서 남은 재현된 Important는 없다.
2. held-out synthetic의 Basic Pitch 비교와 cached stem 재합산/누출 수치는 이번 기능 완료의 차단 조건이 아닌, 정확도·분리 품질 주장을 확장할 때의 후속 근거다. 수행 시 ETA 정답 성능으로 일반화하지 않는다.
