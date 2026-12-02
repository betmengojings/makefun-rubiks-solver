// Local test for the make.fun rubiks-cube-solver-01 entry.
//
//   node test.mjs
//
// 1. Runs main.ts on the kit's practice set and scores it with the kit's own scorer
//    (kit/program/scorer/score.ts), printing the score and per-instance move counts.
// 2. Generates 10 fresh random scrambles exactly as the contest generator describes them
//    (16-18 face turns, no cancelling neighbours), runs main.ts on them, and verifies every
//    returned solution by replaying it with the kit checker's own cube model
//    (kit/program/scorer/checker/cube.mjs) — an implementation independent of the solver's.
//
// Exits non-zero if any cube is left unsolved. Takes ~2 minutes (the solver spends its
// per-set time budget improving solutions).

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Cube, parseMoves } from './kit/program/scorer/checker/cube.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
let failures = 0;

function runSolver(inputDir, outputDir) {
  const t = Date.now();
  execFileSync('node', [join(ROOT, 'main.ts')], {
    env: { ...process.env, MAKEFUN_INPUT_DIR: inputDir, MAKEFUN_OUTPUT_DIR: outputDir },
    stdio: 'inherit',
  });
  return Date.now() - t;
}

function verifySet(inputDir, outputDir, label) {
  const lengths = [];
  for (const id of readdirSync(inputDir).sort()) {
    const facelets = readFileSync(join(inputDir, id, 'cube.txt'), 'utf8').trim();
    const solution = readFileSync(join(outputDir, id, 'solution.txt'), 'utf8');
    const moves = parseMoves(solution);
    if (moves === null) { console.log(`${label} ${id}: INVALID move string`); failures++; continue; }
    const cube = Cube.fromFacelets(facelets);
    const solved = cube !== null && cube.apply(moves).isSolved();
    if (!solved) failures++;
    lengths.push(moves.length);
    console.log(`${label} ${id}: ${moves.length} moves — ${solved ? 'SOLVED' : 'NOT SOLVED'}`);
  }
  return lengths;
}

// --- 1. practice set through the kit scorer
{
  const out = mkdtempSync(join(tmpdir(), 'rubiks-practice-out-'));
  const scores = mkdtempSync(join(tmpdir(), 'rubiks-practice-scores-'));
  const ms = runSolver(join(ROOT, 'kit/practice/input'), out);
  execFileSync('node', [join(ROOT, 'kit/program/scorer/score.ts')], {
    env: { ...process.env, MAKEFUN_OUTPUT_DIR: out, MAKEFUN_REFERENCE_DIR: join(ROOT, 'kit/practice/reference'), MAKEFUN_SCORES_DIR: scores },
    stdio: 'inherit',
  });
  const s = JSON.parse(readFileSync(join(scores, 'scores.json'), 'utf8'));
  console.log(`practice: score ${s.score} (house baseline scores 564967), passed ${s.passed}, answered ${s.answered}/${s.instances}, solver wall ${ms} ms`);
  if (s.passed !== 1) failures++;
}

// --- 2. fresh random scrambles, verified by replay with the checker's cube model
{
  let state = 20261201;
  const rnd = () => (state = (state * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const input = mkdtempSync(join(tmpdir(), 'rubiks-random-in-'));
  const out = mkdtempSync(join(tmpdir(), 'rubiks-random-out-'));
  const scrambleLens = [];
  for (let k = 0; k < 10; k++) {
    const id = 'i' + String(k + 1).padStart(3, '0');
    const L = 16 + Math.floor(rnd() * 3); // 16..18 moves
    const cube = new Cube();
    let lastFace = -1;
    const scramble = [];
    while (scramble.length < L) {
      const m = Math.floor(rnd() * 18);
      const face = (m / 3) | 0;
      // the generator's rule: never the same face twice running, and two opposite faces only in
      // the order U D, R L, F B (face === last-3 is rejected)
      if (lastFace !== -1 && (face === lastFace || face === lastFace - 3)) continue;
      lastFace = face;
      scramble.push(m);
    }
    cube.apply(scramble);
    scrambleLens.push(L);
    mkdirSync(join(input, id), { recursive: true });
    writeFileSync(join(input, id, 'cube.txt'), cube.toFacelets() + '\n');
  }
  const ms = runSolver(input, out);
  const lengths = verifySet(input, out, 'random');
  console.log(`random: scramble lengths ${scrambleLens.join(',')}; solution lengths ${lengths.join(',')}; solver wall ${ms} ms`);
}

console.log(failures === 0 ? 'ALL TESTS PASSED' : `${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
