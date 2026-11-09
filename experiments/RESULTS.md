# 실험 기록 (리드 낮은 음 누락 → DSP V2 / 고품질 stem 모드)

재현: `node scripts/bench-lead.mjs`, `node scripts/bench-compare.mjs`, `node experiments/poc/eval-bp.mjs`(Basic Pitch 출력은 `scripts/ml/basicpitch.py` 로 먼저 생성), `node experiments/poc/eval-fusion.mjs`, `node experiments/poc/eval-8bit.mjs`, `node experiments/compare-eta.mjs`.
오디오·모델 가중치·stem·분석 PCM 은 gitignore(`experiments/**/*.wav`, `experiments/stems/`, `.tools/`, `data/`). 보존 기준: `experiments/baseline/`(변경 전 분석기 원본 복사 + ETA 0~30 트랙별 note/null/conf JSON).

- 합성 평가 seed 7/19/41 은 튜닝 중 사용되어 **독립 보류 평가가 아님**. 독립 평가 seed 는 별도 검토자가 정한다.
- ETA 는 정답 채보가 없어 검출률/옥타브 분포만 기록(정확도 % 주장 금지).
- 상세 표와 해석: `docs/product-brief.md` §10.
