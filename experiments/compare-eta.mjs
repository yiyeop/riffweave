// 같은 ETA 0~30 분석 입력으로 fast / sensitive(V2) / quality(stem+BP) 트랙 검출률·옥타브 분포 비교 (정답 없음 → 정확도 % 주장 금지)
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { analyze } from '../src/analysis/analyze.js';
const b = execFileSync('ffmpeg', ['-v', 'error', '-i', 'experiments/baseline/eta_0_30_analysis_pcm.wav', '-ac', '1', '-ar', '22050', '-f', 'f32le', 'pipe:1'], { maxBuffer: 1 << 28 });
const pcm = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
const oc = (a) => { const o = {}; a.filter((x) => x != null).forEach((m) => { const k = Math.floor(m / 12) - 1; o[k] = (o[k] || 0) + 1; }); return o; };
const rate = (a) => a ? (a.filter((x) => x != null).length / a.length * 100).toFixed(0) + '%' : '–';
const rows = [];
for (const mode of ['fast', 'sensitive']) { const r = analyze(pcm, 22050, { mode }); rows.push({ mode, bpm: r.metrics.bpm, lead: rate(r.tracks.lead), leadOct: oc(r.tracks.lead), bass: rate(r.tracks.bass), bassOct: oc(r.tracks.bass) }); }
const res = JSON.parse(fs.readFileSync('data/results.json', 'utf8')).filter((x) => x.mode === 'quality' && x.source === 'url').pop();
if (res?.analysis) rows.push({ mode: 'quality(stem+BP)', bpm: res.metrics.bpm, lead: rate(res.analysis.lead) + ' (보컬 stem)', leadOct: oc(res.analysis.lead), lead2: rate(res.analysis.lead2) + ' (other stem)', lead2Oct: oc(res.analysis.lead2), bass: rate(res.analysis.bass) + ' (bass stem)', bassOct: oc(res.analysis.bass), provenance: res.provenance?.demucs?.weights_sha256?.slice(0, 12) });
fs.writeFileSync('experiments/compare-eta.json', JSON.stringify({ input: 'eta_0_30_analysis_pcm.wav (분석 입력 PCM; quality 는 별도로 원본 44.1k 스테레오를 Demucs 에 투입)', note: '정답 채보 없음 — 검출률/옥타브 분포만. 정확도 향상 주장 금지.', rows }, null, 1));
for (const r of rows) console.log(JSON.stringify(r));
