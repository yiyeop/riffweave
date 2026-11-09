# Third-party notices

| 구성요소 | 사용 방식 | 라이선스 | 비고 |
|---|---|---|---|
| Strudel (`@strudel/web` 1.3.0) | 브라우저에서 jsDelivr CDN 으로 로드, 격리 iframe 재생 | AGPL-3.0 | 이 프로젝트도 AGPL-3.0-or-later. 네트워크로 제공 시 소스 제공 의무 검토 필요 |
| dirt-samples | 재생 시 GitHub 에서 샘플 로드 | 샘플별 상이(Tidal Cycles 배포본) | 상업 이용 전 개별 확인 필요 |
| yt-dlp | 로컬 헬퍼가 자식 프로세스로 호출(번들 안 함, `.tools/venv` 에 개발자가 설치) | Unlicense | 제출물에 포함하지 않음 |
| FFmpeg / ffprobe | 로컬 헬퍼가 자식 프로세스로 호출(번들 안 함) | LGPL/GPL (빌드에 따라) | 제출물에 포함하지 않음 |
| 데모 오디오 | `scripts/make-demo.js` 가 직접 합성 | 본 프로젝트 | 외부 음원 미사용 |

| Demucs 4.1.0 (`demucs`) | 고품질 모드: 로컬 Python 러너가 4-stem 분리 (`.tools/venv-ml`, 번들 안 함) | MIT | 저장소는 2025-01 아카이브됨 |
| Demucs 가중치 `adefossez/HTDemucs` `955717e8.safetensors` | HF 에서 최초 실행 시 내려받음(84,025,440 B, sha256 `d9fa14133cfcc034a6758923bb3a8ca9f8dfd0b582134643bbf83f72c17576dd`), safetensors 로드 | **미확인** (HF 모델 카드 확인 필요) | 상업 이용 전 확인 |
| Basic Pitch 0.4.0 (`basic-pitch`) + `nmp.onnx` | 고품질 모드: 보컬/반주 stem 노트 추출(ONNX 런타임 1.31.1, TensorFlow 없음) | Apache-2.0 | 모델 sha256 은 결과의 provenance 에 기록 |
| PyTorch 2.15.0 / torchaudio / soundfile / numpy / onnxruntime / safetensors | 위 러너의 런타임 | BSD-3 / MIT 계열 | 번들 안 함 |

런타임 npm 의존성은 없습니다.
