// 정답 있는 합성 시나리오를 wav + truth JSON 으로 저장 (Basic Pitch / Demucs 입력용). 오디오는 gitignore.
import fs from 'node:fs';
import { SCENARIOS, build } from '../../scripts/bench-lead.mjs';
import { toWav } from '../../src/server/wav.js';
const seed = Number(process.argv[2] || 3), dir = 'experiments/poc/synth';
fs.mkdirSync(dir, { recursive: true });
const index = [];
SCENARIOS.forEach((sc, i) => {
  const { pcm, centers, truth } = build(sc, seed);
  const name = `s${i}_${sc.name.split(/[ (]/)[0]}`;
  fs.writeFileSync(`${dir}/${name}.wav`, toWav(pcm));
  fs.writeFileSync(`${dir}/${name}.json`, JSON.stringify({ name: sc.name, truth, centers }));
  index.push(name);
});
fs.writeFileSync(`${dir}/index.json`, JSON.stringify(index));
console.log(index.length, 'scenarios written');
