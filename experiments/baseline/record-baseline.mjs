// 변경 전(baseline) 분석기를 ETA 0~30초 분석 입력 PCM 에 돌려 결과를 기록한다. 정답 채보가 없으므로 정확도(%)가 아니라 "검출률/옥타브 분포"만 기록한다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import * as base from './analyze.baseline.diag.js';
const dir = path.dirname(fileURLToPath(import.meta.url));
const wav = path.join(dir, process.argv[2] || 'eta_0_30_analysis_pcm.wav');
const b = execFileSync('ffmpeg', ['-v', 'error', '-i', wav, '-ac', '1', '-ar', '22050', '-f', 'f32le', 'pipe:1'], { maxBuffer: 1 << 28 });
const pcm = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
base.__diag.length = 0;
const r = base.analyze(pcm);
const hist = (a) => { const h = {}; a.filter((x) => x != null).forEach((m) => (h[m] = (h[m] || 0) + 1)); return h; };
const octs = (a) => { const o = {}; a.filter((x) => x != null).forEach((m) => { const k = Math.floor(m / 12) - 1; o[k] = (o[k] || 0) + 1; }); return o; };
const out = {
  input: path.basename(wav), seconds: r.seconds, metrics: r.metrics, code: r.code,
  lead: { notes: r.tracks.lead, voicedRate: r.tracks.lead.filter((x) => x != null).length / r.tracks.lead.length, midiHist: hist(r.tracks.lead), octaveHist: octs(r.tracks.lead),
    diag: base.__diag.map((d) => (d ? (d.gated ? { gated: true } : { midi: d.midi, conf: Number(d.conf.toFixed(2)) }) : null)) },
  bass: { notes: r.tracks.bass, voicedRate: r.tracks.bass.filter((x) => x != null).length / r.tracks.bass.length, midiHist: hist(r.tracks.bass), octaveHist: octs(r.tracks.bass) },
  drums: r.tracks.drums,
  note: '정답 채보 없음 — 검출률/분포만 기록. 정확도 % 주장 금지.',
};
fs.writeFileSync(path.join(dir, 'baseline-eta_0_30.json'), JSON.stringify(out, null, 1));
console.log('lead voicedRate', out.lead.voicedRate.toFixed(2), 'octaves', out.lead.octaveHist, '| bass voicedRate', out.bass.voicedRate.toFixed(2), 'octaves', out.bass.octaveHist, '| bpm', r.metrics.bpm, 'bars', r.metrics.bars);
const lowConf = out.lead.diag.filter((d) => d && d.conf != null && d.conf < 4 && d.midi >= 48 && d.midi <= 60).length;
console.log('MIDI48~60 에서 conf<4.0 라 탈락한 스텝:', lowConf, '/', out.lead.diag.filter((d) => d && d.conf != null && d.midi >= 48 && d.midi <= 60).length);
