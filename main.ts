// rubiks-cube-solver-01 entry: a 3x3x3 solver built on Kociemba's two-phase algorithm.
//
// Design notes (all tables are generated at startup from the cube's geometry; nothing is
// loaded from disk and nothing is read from the clock, so two runs write identical bytes):
//   - The cube is held in cubie form (corner/edge permutations and orientations).
//   - Phase 1 searches (IDA*) for a move sequence that brings the cube into the subgroup
//     G1 = <U, D, R2, L2, F2, B2>: all edges and corners oriented, slice edges in the slice.
//     It is guided by two pruning tables, (twist, slice position) and (flip, slice position).
//   - Phase 2 solves inside G1 with only the ten G1 moves, guided by two more pruning
//     tables, (corner permutation, slice permutation) and (edge permutation, slice
//     permutation).
//   - The driver enumerates phase-1 solutions by increasing length and, for each, tries to
//     complete a total solution shorter than the best found so far. Each cube is searched
//     both as dealt and inverted (inverting the inverse's answer solves the original), and
//     the shorter answer wins. The search is cut off by a fixed node budget (never by
//     time), which keeps the output deterministic.
// Input/output follow the program/v1 contract: read /input/<id>/cube.txt (54 facelets),
// write /output/<id>/solution.txt with the move string. MAKEFUN_INPUT_DIR and
// MAKEFUN_OUTPUT_DIR override the roots for local runs, as the kit's starter does.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cube model. Faces U R F D L B; corners URF UFL ULB UBR DFR DLF DBL DRB;
// edges UR UF UL UB DR DF DL DB FR FL BL BR. A move is face * 3 + power with
// power 0, 1, 2 meaning one, two, three clockwise quarter turns (HTM counts
// each as one move). BASIC[f] is one clockwise quarter turn of face f, as a
// cubie permutation with orientation deltas (the standard cubie geometry).
// ---------------------------------------------------------------------------

const FACES = 'URFDLB';

const BASIC: { cp: number[]; co: number[]; ep: number[]; eo: number[] }[] = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

interface Cubie { cp: number[]; co: number[]; ep: number[]; eo: number[] }

function solvedCubie(): Cubie {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}

/** c = c * m in place (the move m acts on the right), the contest's convention. */
function multiplyInPlace(c: Cubie, m: { cp: number[]; co: number[]; ep: number[]; eo: number[] }): void {
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  for (let to = 0; to < 8; to++) {
    const from = m.cp[to];
    cp[to] = c.cp[from];
    co[to] = (c.co[from] + m.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = m.ep[to];
    ep[to] = c.ep[from];
    eo[to] = (c.eo[from] + m.eo[to]) % 2;
  }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
}

// The 18 moves as cubie effects, built by repeating the quarter turns.
const MOVE_CUBIE: { cp: number[]; co: number[]; ep: number[]; eo: number[] }[] = [];
for (let face = 0; face < 6; face++) {
  for (let power = 0; power < 3; power++) {
    const c = solvedCubie();
    for (let k = 0; k <= power; k++) multiplyInPlace(c, BASIC[face]);
    MOVE_CUBIE.push(c);
  }
}

// Facelet layout of the net (Kociemba's order): corner and edge sticker indices.
const f9 = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET: number[][] = [
  [f9('U', 9), f9('R', 1), f9('F', 3)], [f9('U', 7), f9('F', 1), f9('L', 3)],
  [f9('U', 1), f9('L', 1), f9('B', 3)], [f9('U', 3), f9('B', 1), f9('R', 3)],
  [f9('D', 3), f9('F', 9), f9('R', 7)], [f9('D', 1), f9('L', 9), f9('F', 7)],
  [f9('D', 7), f9('B', 9), f9('L', 7)], [f9('D', 9), f9('R', 9), f9('B', 7)],
];
const EDGE_FACELET: number[][] = [
  [f9('U', 6), f9('R', 2)], [f9('U', 8), f9('F', 2)], [f9('U', 4), f9('L', 2)], [f9('U', 2), f9('B', 2)],
  [f9('D', 6), f9('R', 8)], [f9('D', 2), f9('F', 8)], [f9('D', 4), f9('L', 8)], [f9('D', 8), f9('B', 8)],
  [f9('F', 6), f9('R', 4)], [f9('F', 4), f9('L', 6)], [f9('B', 6), f9('L', 4)], [f9('B', 4), f9('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

/** Parse a 54-letter facelet string into cubie form (null when it names no cube). */
function fromFacelets(s: string): Cubie | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCubie();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const name = s[CORNER_FACELET[i][ori]] + s[CORNER_FACELET[i][(ori + 1) % 3]] + s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.indexOf(name);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.indexOf(a + b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.indexOf(b + a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

// ---------------------------------------------------------------------------
// Coordinates. twist: base-3 corner orientations (2187). flip: base-2 edge
// orientations (2048). slicePos: which 4 of the 12 edge positions hold the
// slice edges FR FL BL BR (495; the solved value is 494). Phase 2 adds
// cornerPerm (40320), edgePerm of the eight U/D edges (40320) and slicePerm,
// the order of the slice edges inside the slice (24); identity ranks to 0.
// ---------------------------------------------------------------------------

const CNK: number[][] = [];
for (let n = 0; n <= 12; n++) {
  CNK.push([]);
  for (let k = 0; k <= 12; k++) {
    CNK[n].push(k < 0 || k > n ? 0 : k === 0 || k === n ? 1 : CNK[n - 1][k - 1] + CNK[n - 1][k]);
  }
}

function twistCoord(co: number[]): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}
function flipCoord(eo: number[]): number {
  let t = 0;
  for (let i = 0; i < 11; i++) t = t * 2 + eo[i];
  return t;
}
function sliceCoord(ep: number[]): number {
  let rank = 0;
  let k = 0;
  for (let pos = 0; pos < 12; pos++) {
    if (ep[pos] >= 8) {
      k++;
      rank += CNK[pos][k];
    }
  }
  return rank;
}
function permRank(a: number[], n: number): number {
  let rank = 0;
  for (let i = 0; i < n - 1; i++) {
    let cnt = 0;
    for (let j = i + 1; j < n; j++) if (a[j] < a[i]) cnt++;
    rank = rank * (n - i) + cnt;
  }
  return rank;
}
function permUnrank(rank: number, n: number): number[] {
  const lehmer = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    lehmer[i] = rank % (n - i);
    rank = Math.floor(rank / (n - i));
  }
  const avail = Array.from({ length: n }, (_, i) => i);
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) out[i] = avail.splice(lehmer[i], 1)[0];
  return out;
}
function slicePositions(rank: number): number[] {
  const pos = [0, 0, 0, 0];
  let x = 11;
  for (let k = 4; k >= 1; k--) {
    while (CNK[x][k] > rank) x--;
    pos[k - 1] = x;
    rank -= CNK[x][k];
    x--;
  }
  return pos;
}

const SLICE_SOLVED = 494;

// Coordinate move tables, generated once at startup.
const twistMove = new Uint16Array(2187 * 18);
const flipMove = new Uint16Array(2048 * 18);
const sliceMove = new Uint16Array(495 * 18);

function buildOrientationAndSliceTables(): void {
  const co = new Array<number>(8);
  const eo = new Array<number>(12);
  for (let t = 0; t < 2187; t++) {
    let v = t;
    let sum = 0;
    for (let i = 6; i >= 0; i--) {
      co[i] = v % 3;
      sum += co[i];
      v = Math.floor(v / 3);
    }
    co[7] = (3 - (sum % 3)) % 3;
    for (let m = 0; m < 18; m++) {
      const mv = MOVE_CUBIE[m];
      let nt = 0;
      for (let to = 0; to < 7; to++) nt = nt * 3 + ((co[mv.cp[to]] + mv.co[to]) % 3);
      twistMove[t * 18 + m] = nt;
    }
  }
  for (let t = 0; t < 2048; t++) {
    let sum = 0;
    for (let i = 10; i >= 0; i--) {
      eo[i] = (t >> (10 - i)) & 1;
      sum += eo[i];
    }
    eo[11] = sum % 2;
    for (let m = 0; m < 18; m++) {
      const mv = MOVE_CUBIE[m];
      let nt = 0;
      for (let to = 0; to < 11; to++) nt = nt * 2 + ((eo[mv.ep[to]] + mv.eo[to]) % 2);
      flipMove[t * 18 + m] = nt;
    }
  }
  for (let s = 0; s < 495; s++) {
    const pos = slicePositions(s);
    const ep = new Array<number>(12);
    let sliceIdx = 0;
    let other = 0;
    for (let p = 0; p < 12; p++) {
      if (sliceIdx < 4 && pos[sliceIdx] === p) {
        ep[p] = 8 + sliceIdx;
        sliceIdx++;
      } else {
        ep[p] = other++;
      }
    }
    for (let m = 0; m < 18; m++) {
      const mv = MOVE_CUBIE[m];
      const nep = new Array<number>(12);
      for (let to = 0; to < 12; to++) nep[to] = ep[mv.ep[to]];
      sliceMove[s * 18 + m] = sliceCoord(nep);
    }
  }
}

// The ten G1 moves as move numbers, and their indices in the phase-2 tables.
const G1_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16]; // U U2 U' D D2 D' R2 L2 F2 B2
const cPermMove = new Uint16Array(40320 * 10);
const ePermMove = new Uint16Array(40320 * 10);
const slicePermMove = new Uint8Array(24 * 10);

function buildPhase2Tables(): void {
  for (let c = 0; c < 40320; c++) {
    const cp = permUnrank(c, 8);
    for (let g = 0; g < 10; g++) {
      const mv = MOVE_CUBIE[G1_MOVES[g]];
      const ncp = new Array<number>(8);
      for (let to = 0; to < 8; to++) ncp[to] = cp[mv.cp[to]];
      cPermMove[c * 10 + g] = permRank(ncp, 8);
    }
  }
  for (let e = 0; e < 40320; e++) {
    const head = permUnrank(e, 8);
    const ep = [...head, 8, 9, 10, 11];
    for (let g = 0; g < 10; g++) {
      const mv = MOVE_CUBIE[G1_MOVES[g]];
      const nep = new Array<number>(12);
      for (let to = 0; to < 12; to++) nep[to] = ep[mv.ep[to]];
      ePermMove[e * 10 + g] = permRank(nep.slice(0, 8), 8);
    }
  }
  for (let s = 0; s < 24; s++) {
    const tail = permUnrank(s, 4).map((v) => v + 8);
    const ep = [0, 1, 2, 3, 4, 5, 6, 7, ...tail];
    for (let g = 0; g < 10; g++) {
      const mv = MOVE_CUBIE[G1_MOVES[g]];
      const nep = new Array<number>(12);
      for (let to = 0; to < 12; to++) nep[to] = ep[mv.ep[to]];
      slicePermMove[s * 10 + g] = permRank(nep.slice(8).map((v) => v - 8), 4);
    }
  }
}

// Pruning tables by breadth-first search from the solved coordinate.
function bfs(size: number, start: number, moveCount: number, trans: (state: number, moveIdx: number) => number): Int8Array {
  const dist = new Int8Array(size).fill(-1);
  dist[start] = 0;
  let frontier: number[] = [start];
  let depth = 0;
  while (frontier.length > 0) {
    depth++;
    const next: number[] = [];
    for (const st of frontier) {
      for (let mi = 0; mi < moveCount; mi++) {
        const ns = trans(st, mi);
        if (dist[ns] === -1) {
          dist[ns] = depth;
          next.push(ns);
        }
      }
    }
    frontier = next;
  }
  return dist;
}

let pruneTwistSlice: Int8Array;
let pruneFlipSlice: Int8Array;
let pruneCpermSlice: Int8Array;
let pruneEpermSlice: Int8Array;

function buildPruningTables(): void {
  pruneTwistSlice = bfs(2187 * 495, SLICE_SOLVED, 18, (st, m) => {
    const t = Math.floor(st / 495);
    const s = st % 495;
    return twistMove[t * 18 + m] * 495 + sliceMove[s * 18 + m];
  });
  pruneFlipSlice = bfs(2048 * 495, SLICE_SOLVED, 18, (st, m) => {
    const t = Math.floor(st / 495);
    const s = st % 495;
    return flipMove[t * 18 + m] * 495 + sliceMove[s * 18 + m];
  });
  pruneCpermSlice = bfs(40320 * 24, 0, 10, (st, g) => {
    const c = Math.floor(st / 24);
    const s = st % 24;
    return cPermMove[c * 10 + g] * 24 + slicePermMove[s * 10 + g];
  });
  pruneEpermSlice = bfs(40320 * 24, 0, 10, (st, g) => {
    const e = Math.floor(st / 24);
    const s = st % 24;
    return ePermMove[e * 10 + g] * 24 + slicePermMove[s * 10 + g];
  });
}

// ---------------------------------------------------------------------------
// Search. A node budget (counted identically on every run) bounds the work.
// ---------------------------------------------------------------------------

const BUDGET_EXCEEDED = { budget: true };
let nodes = 0;
let nodeBudget = 15_000_000; // per search direction; see solveCube

function tick(): void {
  if (++nodes > nodeBudget) throw BUDGET_EXCEEDED;
}

const faceOf = (m: number): number => Math.floor(m / 3);
const axisOf = (face: number): number => face % 3; // U/D 0, R/L 1, F/B 2

// Phase 2: depth-first search for any solution of length at most `rem`,
// appending to path2. Returns true on success.
function dfs2(rem: number, cperm: number, eperm: number, sliceperm: number, lastFace: number, path2: number[]): boolean {
  tick();
  if (cperm === 0 && eperm === 0 && sliceperm === 0) return true;
  if (rem === 0) return false;
  const h = Math.max(pruneCpermSlice[cperm * 24 + sliceperm], pruneEpermSlice[eperm * 24 + sliceperm]);
  if (h > rem) return false;
  for (let g = 0; g < 10; g++) {
    const m = G1_MOVES[g];
    const face = faceOf(m);
    if (face === lastFace) continue;
    if (lastFace >= 0 && axisOf(face) === axisOf(lastFace) && face < lastFace) continue;
    path2.push(m);
    if (dfs2(rem - 1, cPermMove[cperm * 10 + g], ePermMove[eperm * 10 + g], slicePermMove[sliceperm * 10 + g], face, path2)) return true;
    path2.pop();
  }
  return false;
}

interface SolveState {
  start: Cubie;
  best: number[] | null;
  bestLen: number;
  firstOnly: boolean;
  done: boolean;
}

// Phase 1: enumerate sequences of exactly `rem` moves that land in G1; for
// each, try to complete a solution shorter than the incumbent best.
function dfs1(rem: number, twist: number, flip: number, slice: number, lastFace: number, path1: number[], st: SolveState): void {
  tick();
  if (rem === 0) {
    if (twist !== 0 || flip !== 0 || slice !== SLICE_SOLVED) return;
    // Rebuild the cubie state this phase-1 path reaches.
    const c = solvedCubie();
    c.cp = st.start.cp.slice();
    c.co = st.start.co.slice();
    c.ep = st.start.ep.slice();
    c.eo = st.start.eo.slice();
    for (const m of path1) multiplyInPlace(c, MOVE_CUBIE[m]);
    const cperm = permRank(c.cp, 8);
    const eperm = permRank(c.ep.slice(0, 8), 8);
    const sliceperm = permRank(c.ep.slice(8).map((v) => v - 8), 4);
    const lb2 = Math.max(pruneCpermSlice[cperm * 24 + sliceperm], pruneEpermSlice[eperm * 24 + sliceperm]);
    const limit = st.bestLen - path1.length - 1;
    if (lb2 > limit) return;
    const path2: number[] = [];
    if (dfs2(limit, cperm, eperm, sliceperm, -1, path2)) {
      st.best = [...path1, ...path2];
      st.bestLen = st.best.length;
      if (st.firstOnly) st.done = true;
    }
    return;
  }
  const h = Math.max(pruneTwistSlice[twist * 495 + slice], pruneFlipSlice[flip * 495 + slice]);
  if (h > rem) return;
  if (h === 0) return; // in G1 already: a shorter phase 1 covers this state
  for (let m = 0; m < 18; m++) {
    const face = faceOf(m);
    if (face === lastFace) continue;
    if (lastFace >= 0 && axisOf(face) === axisOf(lastFace) && face < lastFace) continue;
    path1.push(m);
    dfs1(rem - 1, twistMove[twist * 18 + m], flipMove[flip * 18 + m], sliceMove[slice * 18 + m], face, path1, st);
    path1.pop();
    if (st.done) return;
  }
}

// One improvement search over a single cube: phase-1 lengths in increasing
// order, each phase-1 path completed by the best phase-2 the budget allows.
// Returns the shortest solution found, or null when the budget ran out first.
function search(start: Cubie, budget: number): number[] | null {
  const twist0 = twistCoord(start.co);
  const flip0 = flipCoord(start.eo);
  const slice0 = sliceCoord(start.ep);
  const h1 = Math.max(pruneTwistSlice[twist0 * 495 + slice0], pruneFlipSlice[flip0 * 495 + slice0]);

  const st: SolveState = { start, best: null, bestLen: 23, firstOnly: false, done: false };
  nodes = 0;
  nodeBudget = budget;
  try {
    for (let d1 = h1; d1 <= 12 && d1 < st.bestLen; d1++) {
      dfs1(d1, twist0, flip0, slice0, -1, [], st);
    }
  } catch (e) {
    if (e !== BUDGET_EXCEEDED) throw e;
  }
  return st.best;
}

/** The inverse cube state: solving it and inverting the answer solves the original. */
function invertCubie(c: Cubie): Cubie {
  const inv = solvedCubie();
  for (let i = 0; i < 8; i++) {
    inv.cp[c.cp[i]] = i;
    inv.co[c.cp[i]] = (3 - c.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    inv.ep[c.ep[i]] = i;
    inv.eo[c.ep[i]] = c.eo[i];
  }
  return inv;
}

const invMoveNum = (m: number): number => Math.floor(m / 3) * 3 + (2 - (m % 3));

function solveCube(start: Cubie): number[] {
  // Search the cube and its inverse with equal budgets and keep the shorter
  // answer: the two searches walk different trees, so one often beats the
  // other by a move or two. All budgets are node counts, never the clock.
  const PER_DIRECTION = 15_000_000;
  const fwd = search(start, PER_DIRECTION);
  if (fwd !== null && fwd.length <= 17) return fwd;
  const invSol = search(invertCubie(start), PER_DIRECTION);
  const bwd = invSol === null ? null : invSol.slice().reverse().map(invMoveNum);
  if (fwd !== null && (bwd === null || fwd.length <= bwd.length)) return fwd;
  if (bwd !== null) return bwd;

  // Fallback: take the first phase-1 path and the first phase-2 completion.
  // Mirrors the house baseline's contract (a first solution of at most 22
  // moves exists for every cube here); practically unreachable.
  const twist0 = twistCoord(start.co);
  const flip0 = flipCoord(start.eo);
  const slice0 = sliceCoord(start.ep);
  const h1 = Math.max(pruneTwistSlice[twist0 * 495 + slice0], pruneFlipSlice[flip0 * 495 + slice0]);
  const fb: SolveState = { start, best: null, bestLen: 31, firstOnly: true, done: false };
  nodes = 0;
  nodeBudget = 40_000_000;
  try {
    for (let d1 = h1; d1 <= 14 && !fb.done; d1++) {
      dfs1(d1, twist0, flip0, slice0, -1, [], fb);
    }
  } catch (e) {
    if (e !== BUDGET_EXCEEDED) throw e;
  }
  if (fb.best === null) throw new Error('no solution found');
  return fb.best;
}

// ---------------------------------------------------------------------------

const moveName = (m: number): string => FACES[faceOf(m)] + ['', '2', "'"][m % 3];

function main(): void {
  buildOrientationAndSliceTables();
  buildPhase2Tables();
  buildPruningTables();

  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  for (const id of readdirSync(I).sort()) {
    const cube = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const moves = solveCube(cube);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
  }
}

main();
