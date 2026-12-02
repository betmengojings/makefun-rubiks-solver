// Rubik's Cube solver for make.fun bounty rubiks-cube-solver-01.
//
// Reads every instance under MAKEFUN_INPUT_DIR (default /input): <id>/cube.txt holds a 54-letter
// facelet string in Kociemba's order (faces U, R, F, D, L, B, nine facelets each). Writes
// <id>/solution.txt under MAKEFUN_OUTPUT_DIR (default /output): a space-separated move string in
// the half-turn metric (U, U2, U', R, ... B') that solves the cube.
//
// Method: Herbert Kociemba's two-phase algorithm, implemented here from the published coordinate
// definitions (twist / flip / slice for phase 1; URFtoDLF / URtoDF / slice-permutation / parity for
// phase 2), with IDA* search over generated move and pruning tables. Two twists on the textbook
// version, both aimed at the contest's scoring (shorter solutions score more, par = scramble
// length - 2, scrambles are only 16-18 moves):
//   1. The search does not stop at its first solution: it keeps looking for shorter ones until a
//      per-cube node/time budget is spent.
//   2. Each cube is searched twice: as given, and as its inverse (a solution of the inverse,
//      reversed and inverted move-by-move, solves the original in the same number of moves). The
//      two-phase search is not direction-symmetric, so the inverse often yields a shorter line.
// A global wall-clock budget (50 s of the contest's 60 s for 10 cubes) is shared across instances;
// each instance gets an equal share of what remains, split between the two directions.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------ cubie model

const FACES = 'URFDLB';
// Corners URF UFL ULB UBR DFR DLF DBL DRB; edges UR UF UL UB DR DF DL DB FR FL BL BR.
interface Cubie { cp: number[]; co: number[]; ep: number[]; eo: number[] }
const solvedCubie = (): Cubie => ({
  cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
  ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
});

// The six clockwise face turns as cubie permutations/orientation deltas (the standard published
// tables for this cubie numbering, as in Kociemba's documentation).
const BASIC: Cubie[] = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

/** In-place: c = c * m (apply m after c). */
function multiply(c: Cubie, m: Cubie): void {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { const f = m.cp[i]; cp[i] = c.cp[f]; co[i] = (c.co[f] + m.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { const f = m.ep[i]; ep[i] = c.ep[f]; eo[i] = (c.eo[f] + m.eo[i]) % 2; }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
}

/** The cubie inverse: inv * c = c * inv = solved. */
function inverseOf(c: Cubie): Cubie {
  const n = solvedCubie();
  for (let i = 0; i < 8; i++) n.cp[c.cp[i]] = i;
  for (let i = 0; i < 8; i++) n.co[i] = (3 - c.co[n.cp[i]]) % 3;
  for (let i = 0; i < 12; i++) n.ep[c.ep[i]] = i;
  for (let i = 0; i < 12; i++) n.eo[i] = c.eo[n.ep[i]];
  return n;
}

// ------------------------------------------------------------- facelet decoding

const cf = (face: string, n: number) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [cf('U', 9), cf('R', 1), cf('F', 3)], [cf('U', 7), cf('F', 1), cf('L', 3)],
  [cf('U', 1), cf('L', 1), cf('B', 3)], [cf('U', 3), cf('B', 1), cf('R', 3)],
  [cf('D', 3), cf('F', 9), cf('R', 7)], [cf('D', 1), cf('L', 9), cf('F', 7)],
  [cf('D', 7), cf('B', 9), cf('L', 7)], [cf('D', 9), cf('R', 9), cf('B', 7)],
];
const EDGE_FACELET = [
  [cf('U', 6), cf('R', 2)], [cf('U', 8), cf('F', 2)], [cf('U', 4), cf('L', 2)], [cf('U', 2), cf('B', 2)],
  [cf('D', 6), cf('R', 8)], [cf('D', 2), cf('F', 8)], [cf('D', 4), cf('L', 8)], [cf('D', 8), cf('B', 8)],
  [cf('F', 6), cf('R', 4)], [cf('F', 4), cf('L', 6)], [cf('B', 6), cf('L', 4)], [cf('B', 4), cf('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

/** Parse a 54-letter facelet string into a cubie, or null when it names no legal cube. */
function fromFacelets(s: string): Cubie | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCubie();
  const seenC = new Set<number>(), seenE = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const a = s[CORNER_FACELET[i][ori]], b = s[CORNER_FACELET[i][(ori + 1) % 3]], d = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === a && cc[1] === b && cc[2] === d);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j); c.cp[i] = j; c.co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b), o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j); c.ep[i] = j; c.eo[i] = o;
  }
  return c;
}

// ----------------------------------------------------------------- coordinates
// A coordinate is a bijection from one aspect of the cubie state to a small integer range, so move
// and pruning tables can be precomputed per coordinate. For a subset S of cubies (size k) the
// permutation coordinate used here is: combinadic index of the positions S occupies (among all
// positions), times k!, plus the Lehmer code of the order S's cubies appear in, scanning positions
// in increasing order. set() fills non-S positions with -1; that partial state is closed under
// multiplication, which is all the table generation needs.

const CNK: number[][] = Array.from({ length: 13 }, (_, n) =>
  Array.from({ length: 13 }, (_, k) => {
    if (k < 0 || k > n) return 0;
    let r = 1; for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
    return r;
  }));
const FACT = [1, 1, 2, 6, 24, 120, 720];

const RANK_CACHE = new Map<string, Int8Array>();
function rankOf(subset: number[]): Int8Array {
  const key = subset.join(',');
  let r = RANK_CACHE.get(key);
  if (!r) {
    r = new Int8Array(12).fill(-1);
    subset.forEach((v, i) => { r![v] = i; });
    RANK_CACHE.set(key, r);
  }
  return r;
}

function permGet(perm: number[], subset: number[]): number {
  const rank = rankOf(subset);
  const pos: number[] = [], seq: number[] = [];
  for (let j = 0; j < perm.length; j++) {
    const r = rank[perm[j]];
    if (r >= 0) { pos.push(j); seq.push(r); }
  }
  const k = subset.length;
  let comb = 0;
  for (let i = 0; i < k; i++) comb += CNK[pos[i]][i + 1];
  let leh = 0;
  for (let i = 0; i < k; i++) {
    let smaller = 0;
    for (let j = i + 1; j < k; j++) if (seq[j] < seq[i]) smaller++;
    leh = leh * (k - i) + smaller;
  }
  return comb * FACT[k] + leh;
}

function permSet(perm: number[], subset: number[], coord: number): void {
  const k = subset.length, n = perm.length;
  let leh = coord % FACT[k], comb = Math.floor(coord / FACT[k]);
  const pos = new Array(k);
  for (let i = k; i >= 1; i--) {
    let p = i - 1;
    while (CNK[p + 1][i] <= comb) p++;
    pos[i - 1] = p; comb -= CNK[p][i];
  }
  const avail = subset.slice(), order = new Array(k);
  for (let i = 0; i < k; i++) {
    const d = Math.floor(leh / FACT[k - 1 - i]);
    leh %= FACT[k - 1 - i];
    order[i] = avail.splice(d, 1)[0];
  }
  perm.fill(-1);
  for (let i = 0; i < k; i++) perm[pos[i]] = order[i];
}

// Permutation coordinate of `subset` cubies restricted to a `universe` of positions (used for
// URtoDF: in phase 2 the six U/D-layer edges 0..5 are always among the eight U/D positions 0..7,
// giving C(8,6) * 6! = 20160 values). Returns -1 when a subset cubie sits outside the universe
// (only possible outside phase 2; those move-table entries are never used).
function permGetU(perm: number[], subset: number[], universe: number[]): number {
  const rank = rankOf(subset);
  const pos: number[] = [], seq: number[] = [];
  for (const j of universe) {
    const r = rank[perm[j]];
    if (r >= 0) { pos.push(universe.indexOf(j)); seq.push(r); }
  }
  if (seq.length !== subset.length) return -1;
  const k = subset.length;
  let comb = 0;
  for (let i = 0; i < k; i++) comb += CNK[pos[i]][i + 1];
  let leh = 0;
  for (let i = 0; i < k; i++) {
    let smaller = 0;
    for (let j = i + 1; j < k; j++) if (seq[j] < seq[i]) smaller++;
    leh = leh * (k - i) + smaller;
  }
  return comb * FACT[k] + leh;
}

function permSetU(perm: number[], subset: number[], universe: number[], coord: number): void {
  const k = subset.length;
  let leh = coord % FACT[k], comb = Math.floor(coord / FACT[k]);
  const pos = new Array(k);
  for (let i = k; i >= 1; i--) {
    let p = i - 1;
    while (CNK[p + 1][i] <= comb) p++;
    pos[i - 1] = p; comb -= CNK[p][i];
  }
  const avail = subset.slice(), order = new Array(k);
  for (let i = 0; i < k; i++) {
    const d = Math.floor(leh / FACT[k - 1 - i]);
    leh %= FACT[k - 1 - i];
    order[i] = avail.splice(d, 1)[0];
  }
  perm.fill(-1);
  for (let i = 0; i < k; i++) perm[universe[pos[i]]] = order[i];
}

const twistGet = (c: Cubie) => { let v = 0; for (let i = 0; i < 7; i++) v = 3 * v + c.co[i]; return v; };
const twistSet = (c: Cubie, v: number) => { let p = 0; for (let i = 6; i >= 0; i--) { c.co[i] = v % 3; p += c.co[i]; v = Math.floor(v / 3); } c.co[7] = (3 - (p % 3)) % 3; };
const flipGet = (c: Cubie) => { let v = 0; for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i]; return v; };
const flipSet = (c: Cubie, v: number) => { let p = 0; for (let i = 10; i >= 0; i--) { c.eo[i] = v % 2; p += c.eo[i]; v = Math.floor(v / 2); } c.eo[11] = (2 - (p % 2)) % 2; };
const cornerParity = (c: Cubie) => { let s = 0; for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++; return s % 2; };

const SLICE = [8, 9, 10, 11];            // FR FL BL BR edge cubies
const SLICE_SOLVED = CNK[8][1] + CNK[9][2] + CNK[10][3] + CNK[11][4]; // 494: slice cubies home
const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 495, N_FRTOBR = 11880, N_UUU = 20160;

// ---------------------------------------------------------------------- tables

let MT: Record<string, Int32Array> = {};
let PT: Record<string, Uint8Array> = {};
// Corner-permutation parity after move m: a quarter turn is a corner 4-cycle (odd), a half turn is
// two corner swaps (even).
const parityAfter = (p: number, m: number) => (m % 3 === 1 ? p : 1 - p);
// In phase 2 the slice cubies stay in the slice positions, so the FRtoBR coordinate there is
// always SLICE_SOLVED * 24 + (permutation of the four slice edges, 0..23).
const frtobrP2 = (sp: number, m: number) => MT.frtobr[(SLICE_SOLVED * 24 + sp) * 18 + m] % 24;

function moveTable(kind: 'corner' | 'edge', get: (c: Cubie) => number, set: (c: Cubie, v: number) => void, size: number): Int32Array {
  const table = new Int32Array(size * 18);
  const c = solvedCubie();
  for (let i = 0; i < size; i++) {
    set(c, i);
    for (let face = 0; face < 6; face++) {
      for (let k = 0; k < 3; k++) {
        if (kind === 'corner') { const cp = c.cp, co = c.co; const cc = { cp: cp.slice(), co: co.slice(), ep: c.ep, eo: c.eo }; multiply(cc, BASIC[face]); c.cp = cc.cp; c.co = cc.co; }
        else { const cc = { cp: c.cp, co: c.co, ep: c.ep.slice(), eo: c.eo.slice() }; multiply(cc, BASIC[face]); c.ep = cc.ep; c.eo = cc.eo; }
        const v = get(c); table[i * 18 + face * 3 + k] = v < 0 ? 0 : v;
      }
      // fourth quarter turn restores the coordinate's cubies
      if (kind === 'corner') { const cc = { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep, eo: c.eo }; multiply(cc, BASIC[face]); c.cp = cc.cp; c.co = cc.co; }
      else { const cc = { cp: c.cp, co: c.co, ep: c.ep.slice(), eo: c.eo.slice() }; multiply(cc, BASIC[face]); c.ep = cc.ep; c.eo = cc.eo; }
    }
  }
  return table;
}

function pruningTable(size: number, moves: number[], step: (i: number, m: number) => number, root = 0): Uint8Array {
  const table = new Uint8Array(size).fill(255);
  table[root] = 0;
  let done = 1;
  for (let depth = 0; done < size; depth++) {
    for (let i = 0; i < size; i++) {
      if (table[i] !== depth) continue;
      for (const m of moves) {
        const j = step(i, m);
        if (table[j] === 255) { table[j] = depth + 1; done++; }
      }
    }
  }
  return table;
}

const ALL_MOVES = Array.from({ length: 18 }, (_, m) => m);
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16]; // U U2 U' R2 F2 D D2 D' L2 B2
const IN_MOVES2 = new Set(MOVES2);

function initTables(): void {
  if (MT.twist) return;
  MT.twist = moveTable('corner', twistGet, twistSet, N_TWIST);
  MT.flip = moveTable('edge', flipGet, flipSet, N_FLIP);
  MT.frtobr = moveTable('edge', (c) => permGet(c.ep, SLICE), (c, v) => permSet(c.ep, SLICE, v), N_FRTOBR);
  MT.urftodlf = moveTable('corner', (c) => permGet(c.cp, [0, 1, 2, 3, 4, 5]), (c, v) => permSet(c.cp, [0, 1, 2, 3, 4, 5], v), N_UUU);
  MT.urtodf = moveTable('edge', (c) => permGetU(c.ep, [0, 1, 2, 3, 4, 5], [0, 1, 2, 3, 4, 5, 6, 7]), (c, v) => permSetU(c.ep, [0, 1, 2, 3, 4, 5], [0, 1, 2, 3, 4, 5, 6, 7], v), N_UUU);
  const sliceOf = (frtobr: number) => Math.floor(frtobr / 24);
  PT.sliceTwist = pruningTable(N_TWIST * N_SLICE, ALL_MOVES, (i, m) => {
    const tw = Math.floor(i / N_SLICE), sl = i % N_SLICE;
    return MT.twist[tw * 18 + m] * N_SLICE + sliceOf(MT.frtobr[(sl * 24) * 18 + m]);
  }, SLICE_SOLVED);
  PT.sliceFlip = pruningTable(N_FLIP * N_SLICE, ALL_MOVES, (i, m) => {
    const fl = Math.floor(i / N_SLICE), sl = i % N_SLICE;
    return MT.flip[fl * 18 + m] * N_SLICE + sliceOf(MT.frtobr[(sl * 24) * 18 + m]);
  }, SLICE_SOLVED);
  PT.p2corners = pruningTable(N_UUU * 24 * 2, MOVES2, (i, m) => {
    const par = i % 2, sp = Math.floor(i / 2) % 24, co = Math.floor(i / 48);
    return (MT.urftodlf[co * 18 + m] * 24 + frtobrP2(sp, m)) * 2 + parityAfter(par, m);
  });
  PT.p2edges = pruningTable(N_UUU * 24 * 2, MOVES2, (i, m) => {
    const par = i % 2, sp = Math.floor(i / 2) % 24, co = Math.floor(i / 48);
    return (MT.urtodf[co * 18 + m] * 24 + frtobrP2(sp, m)) * 2 + parityAfter(par, m);
  });
}

// ---------------------------------------------------------------------- search

const NEXT1: number[][] = Array.from({ length: 7 }, (_, last) => {
  const out: number[] = [];
  for (let face = 0; face < 6; face++) {
    if (last !== 6 && (face === last || face === last - 3)) continue;
    for (let p = 0; p < 3; p++) out.push(face * 3 + p);
  }
  return out;
});
const NEXT2: number[][] = Array.from({ length: 7 }, (_, last) =>
  MOVES2.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3)));

interface Budget { nodes: number; deadline: number }

function solveDirection(start: Cubie, budget: Budget): number[] | null {
  const flip0 = flipGet(start), twist0 = twistGet(start), fr0 = permGet(start.ep, SLICE);
  const slice0 = Math.floor(fr0 / 24);
  const dist1 = (fl: number, tw: number, sl: number) =>
    Math.max(PT.sliceFlip[fl * N_SLICE + sl], PT.sliceTwist[tw * N_SLICE + sl]);
  const dist2 = (udf: number, udlf: number, sp: number, par: number) =>
    Math.max(PT.p2edges[(udf * 24 + sp) * 2 + par], PT.p2corners[(udlf * 24 + sp) * 2 + par]);

  const path: number[] = new Array(64).fill(0);
  let best: number[] | null = null;
  let bestLen = 25; // solutions longer than 24 are worthless here; the first found caps this further
  let spent = 0;
  let aborted = false;
  const tick = () => {
    if (++spent > budget.nodes) { aborted = true; return false; }
    if ((spent & 1023) === 0 && Date.now() > budget.deadline) { aborted = true; return false; }
    return true;
  };

  function phase2(depth: number, togo: number, udf: number, udlf: number, sp: number, par: number, last: number): boolean {
    if (!tick()) return false;
    if (togo === 0) return dist2(udf, udlf, sp, par) === 0;
    if (dist2(udf, udlf, sp, par) > togo) return false;
    for (const m of NEXT2[last]) {
      path[depth] = m;
      if (phase2(depth + 1, togo - 1, MT.urtodf[udf * 18 + m], MT.urftodlf[udlf * 18 + m], frtobrP2(sp, m), parityAfter(par, m), (m / 3) | 0)) return true;
      if (aborted) return false;
    }
    return false;
  }

  function startPhase2(d1: number): void {
    // Rebuild the cubie state after the phase-1 path to read the phase-2 coordinates directly
    // (this replaces the usual URtoUL/UBtoDF merge table).
    const c: Cubie = { cp: start.cp.slice(), co: start.co.slice(), ep: start.ep.slice(), eo: start.eo.slice() };
    for (let i = 0; i < d1; i++) {
      const face = BASIC[(path[i] / 3) | 0];
      for (let k = 0; k <= path[i] % 3; k++) multiply(c, face);
    }
    const udf = permGetU(c.ep, [0, 1, 2, 3, 4, 5], [0, 1, 2, 3, 4, 5, 6, 7]);
    const udlf = permGet(c.cp, [0, 1, 2, 3, 4, 5]);
    const sp = permGet(c.ep, SLICE) % 24;
    const par = cornerParity(c);
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    for (let d2 = dist2(udf, udlf, sp, par); d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, udf, udlf, sp, par, last)) {
        best = path.slice(0, d1 + d2);
        bestLen = d1 + d2;
        return;
      }
      if (aborted) return;
    }
  }

  function phase1(depth: number, togo: number, fl: number, tw: number, sl: number, last: number): void {
    if (!tick()) return;
    if (togo === 0) {
      if (fl === 0 && tw === 0 && sl === SLICE_SOLVED && (depth === 0 || !IN_MOVES2.has(path[depth - 1]))) startPhase2(depth);
      return;
    }
    if (dist1(fl, tw, sl) > togo) return;
    for (const m of NEXT1[last]) {
      path[depth] = m;
      phase1(depth + 1, togo - 1, MT.flip[fl * 18 + m], MT.twist[tw * 18 + m], Math.floor(MT.frtobr[(sl * 24) * 18 + m] / 24), (m / 3) | 0);
      if (aborted) return;
    }
  }

  for (let d1 = dist1(flip0, twist0, slice0); d1 < bestLen && !aborted; d1++) {
    phase1(0, d1, flip0, twist0, slice0, 6);
  }
  return best;
}

/** Solve one cube: search forward and (time permitting) on the inverse; keep the shorter line. */
function solveCube(cube: Cubie, sliceMs: number): number[] {
  if (cube.cp.every((v, i) => v === i) && cube.ep.every((v, i) => v === i) &&
      cube.co.every((v) => v === 0) && cube.eo.every((v) => v === 0)) return [];
  const t0 = Date.now();
  const fwd = solveDirection(cube, { nodes: 60_000_000, deadline: t0 + sliceMs / 2 });
  let best = fwd;
  const remaining = t0 + sliceMs - Date.now();
  if (remaining > 250) {
    const invSol = solveDirection(inverseOf(cube), { nodes: 60_000_000, deadline: Date.now() + remaining });
    if (invSol) {
      const converted = invSol.slice().reverse().map((m) => (m % 3 === 1 ? m : m - (m % 3) + (m % 3 === 0 ? 2 : 0)));
      if (!best || converted.length < best.length) best = converted;
    }
  }
  if (!best) {
    // Budget exhausted before any solution (not expected: a first solution is normally found in
    // well under a million nodes). Retry forward with a fresh, generous budget rather than fail.
    best = solveDirection(cube, { nodes: 500_000_000, deadline: Date.now() + 30_000 }) ?? [];
  }
  return best;
}

// ------------------------------------------------------------------------- main

const moveName = (m: number) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

function main(): void {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(I).sort();
  initTables();
  const globalDeadline = Date.now() + 48_000; // contest wall is 60 s for the whole set of 10
  ids.forEach((id, idx) => {
    let moves: number[] = [];
    try {
      const cube = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
      if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
      const sliceMs = Math.max(1500, (globalDeadline - Date.now()) / (ids.length - idx));
      moves = solveCube(cube, sliceMs);
    } catch {
      moves = [];
    }
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
  });
}

main();
