// solver.mjs — a 3x3x3 Rubik's Cube solver built from first principles.
//
// Algorithm: Herbert Kociemba's two-phase algorithm, as described in his
// published explanation of the method. Phase 1 drives any cube into the
// subgroup G1 (all corners and edges oriented, middle-slice edges in the
// middle slice) with an IDA* search over three coordinates (corner twist,
// edge flip, middle-slice positions) guided by pruning tables built by
// breadth-first search. Phase 2 finishes the cube inside G1 using only
// quarter turns of U and D and half turns of R, L, F and B, again IDA*
// over three coordinates (corner permutation, U/D edge permutation,
// middle-slice edge permutation). A branch-and-bound loop keeps the
// shortest solution found within a deterministic node budget, so the
// program never reads the clock and two runs write identical bytes.
//
// Cube model: cubie form. Corners are numbered URF=0, UFL=1, ULB=2,
// UBR=3, DFR=4, DLF=5, DBL=6, DRB=7; edges UR=0, UF=1, UL=2, UB=3,
// DR=4, DF=5, DL=6, DB=7, FR=8, FL=9, BL=10, BR=11. A move is a face
// letter times a power: move number m = face*3 + power, faces in the
// order U, R, F, D, L, B, power 0 a clockwise quarter turn as seen
// looking at the face, 1 a half turn, 2 a counter-clockwise quarter turn
// (the half-turn metric: each counts one move). The six basic quarter
// turns below are the standard cubie tables of this model: for a move M,
// the cubie now at position i is the one that was at M.cp[i] (corners)
// or M.ep[i] (edges), twisted by M.co[i] (mod 3) or flipped by M.eo[i]
// (mod 2).
//
// Facelet strings use Kociemba's order: faces U, R, F, D, L, B, nine
// facelets each, read row by row as the face is seen from outside with
// U up for R, F, L and B, F at the bottom of U's picture and F at the
// top of D's. The solved cube is U*9 R*9 F*9 D*9 L*9 B*9.
//
// Everything in this file is my own code, written from the algorithm's
// published description and the cube geometry above. No code from
// min2phase, kociemba, Cube Explorer, cubejs or any other solver was
// copied; the kit's own cube.mjs was used only as a test oracle (see
// test/difftest.mjs) to check that my move tables agree with the
// competition's definition of the moves.

export const FACES = 'URFDLB';

// ---------------------------------------------------------------------------
// The six basic quarter turns (clockwise as seen looking at the face).
// ---------------------------------------------------------------------------
const BASIC = [
  // U
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // R
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // F
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  // D
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // L
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // B
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Compose two moves: apply A first, then B. The combined move M has
// M.cp[i] = A.cp[B.cp[i]] and M.co[i] = (A.co[B.cp[i]] + B.co[i]) mod 3
// (edges analogously), because the cubie ending at i came through B from
// the position B.cp[i], where A had put the cubie from A.cp[B.cp[i]].
function composeMove(A, B) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = A.cp[B.cp[i]]; co[i] = (A.co[B.cp[i]] + B.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = A.ep[B.ep[i]]; eo[i] = (A.eo[B.ep[i]] + B.eo[i]) % 2; }
  return { cp, co, ep, eo };
}

// All 18 moves: move m = face*3 + power, power 0/1/2 = one/two/three
// quarter turns of the face's basic move.
const MOVES = [];
for (let f = 0; f < 6; f++) {
  let m = BASIC[f];
  MOVES.push(m);
  m = composeMove(m, BASIC[f]);
  MOVES.push(m);
  m = composeMove(m, BASIC[f]);
  MOVES.push(m);
}
// Inverse of move m: same face, power (2 - power) mod 3: a quarter turn's
// inverse is three quarter turns (power 2), a half turn is its own
// inverse, and three quarter turns invert to one.
const INV = MOVES.map((_, m) => ((m / 3) | 0) * 3 + ((2 - (m % 3) + 3) % 3));

export const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ---------------------------------------------------------------------------
// Facelet strings.
// ---------------------------------------------------------------------------
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

/** The facelet string of a cubie cube (54 letters, Kociemba's order). */
export function cubeToFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  }
  return out.join('');
}

/** The cube a facelet string names, or null when it names no cube. */
export function cubeFromFacelets(s) {
  if (typeof s !== 'string') return null;
  s = s.trim();
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  const seenC = new Set(), seenE = new Set();
  for (let i = 0; i < 8; i++) {
    const fl = CORNER_FACELET[i];
    let ori = 0;
    while (ori < 3 && s[fl[ori]] !== 'U' && s[fl[ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const c0 = s[fl[ori]], c1 = s[fl[(ori + 1) % 3]], c2 = s[fl[(ori + 2) % 3]];
    let j = -1;
    for (let k = 0; k < 8; k++) {
      const cc = CORNER_COLOR[k];
      if (cc[0] === c0 && cc[1] === c1 && cc[2] === c2) { j = k; break; }
    }
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j;
    co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const fl = EDGE_FACELET[i];
    const a = s[fl[0]], b = s[fl[1]];
    let j = -1, o = 0;
    for (let k = 0; k < 12; k++) {
      const ec = EDGE_COLOR[k];
      if (ec[0] === a && ec[1] === b) { j = k; break; }
    }
    if (j < 0) {
      for (let k = 0; k < 12; k++) {
        const ec = EDGE_COLOR[k];
        if (ec[0] === b && ec[1] === a) { j = k; o = 1; break; }
      }
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j;
    eo[i] = o;
  }
  const c = { cp, co, ep, eo };
  if (cubeToFacelets(c) !== s) return null;
  return c;
}

/** Applies move M to cube c in place. Scratch arrays are module-level so
 *  the search loop allocates nothing. */
const _tcp = new Array(8), _tco = new Array(8), _tep = new Array(12), _teo = new Array(12);
export function applyMoveToCube(c, M) {
  for (let i = 0; i < 8; i++) { _tcp[i] = c.cp[M.cp[i]]; _tco[i] = (c.co[M.cp[i]] + M.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { _tep[i] = c.ep[M.ep[i]]; _teo[i] = (c.eo[M.ep[i]] + M.eo[i]) % 2; }
  for (let i = 0; i < 8; i++) { c.cp[i] = _tcp[i]; c.co[i] = _tco[i]; }
  for (let i = 0; i < 12; i++) { c.ep[i] = _tep[i]; c.eo[i] = _teo[i]; }
  return c;
}

export function solvedCube() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

export function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Coordinates. Twist (3^7 = 2187) and flip (2^11 = 2048) encode orientations
// with the last cubie determined by the orientation sum. Slice (11880)
// encodes where the four middle-slice edges (FR, FL, BL, BR) sit and in
// which order: the combination of their four positions out of twelve
// (colex rank, 495 values) times the permutation of the four edges (24).
// The solved cube has twist 0, flip 0 and slice 11856: its middle edges
// sit at positions 8, 9, 10, 11, whose colex rank is 494 (494*24 = 11856).
// Phase 2 uses corner permutation (8! = 40320), U/D edge permutation
// (8! = 40320) and middle-slice edge permutation (4! = 24).
// ---------------------------------------------------------------------------
const CHOOSE = [];
for (let n = 0; n <= 12; n++) {
  CHOOSE[n] = [];
  for (let k = 0; k <= 12; k++) CHOOSE[n][k] = (k > n) ? 0 : (k === 0 || k === n) ? 1 : CHOOSE[n - 1][k - 1] + CHOOSE[n - 1][k];
}
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

function twistOf(co) {
  let t = 0, m = 1;
  for (let i = 0; i < 7; i++) { t += co[i] * m; m *= 3; }
  return t;
}
function twistToCo(t) {
  const co = new Array(8).fill(0);
  let s = 0;
  for (let i = 0; i < 7; i++) { co[i] = t % 3; s += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (s % 3)) % 3;
  return co;
}
function flipOf(eo) {
  let f = 0, m = 1;
  for (let i = 0; i < 11; i++) { f += eo[i] * m; m *= 2; }
  return f;
}
function flipToEo(f) {
  const eo = new Array(12).fill(0);
  let s = 0;
  for (let i = 0; i < 11; i++) { eo[i] = f % 2; s += eo[i]; f = (f / 2) | 0; }
  eo[11] = s % 2;
  return eo;
}
function sliceOf(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  const ci = CHOOSE[pos[0]][1] + CHOOSE[pos[1]][2] + CHOOSE[pos[2]][3] + CHOOSE[pos[3]][4];
  const seq = pos.map((p) => ep[p] - 8);
  let pr = 0;
  for (let i = 0; i < 4; i++) {
    let c = 0;
    for (let j = i + 1; j < 4; j++) if (seq[j] < seq[i]) c++;
    pr = pr * (4 - i) + c;
  }
  return ci * 24 + pr;
}
function sliceToEp(s) {
  let ci = (s / 24) | 0, pr = s % 24;
  const pos = new Array(4);
  for (let k = 4; k >= 1; k--) {
    let n = k - 1;
    while (CHOOSE[n + 1][k] <= ci) n++;
    pos[k - 1] = n;
    ci -= CHOOSE[n][k];
  }
  const rest = [8, 9, 10, 11];
  const seq = new Array(4);
  for (let i = 0; i < 4; i++) {
    const f = FACT[3 - i];
    const idx = (pr / f) | 0;
    pr %= f;
    seq[i] = rest.splice(idx, 1)[0];
  }
  const ep = new Array(12);
  let nxt = 0;
  const inSlice = new Set(pos);
  for (let i = 0; i < 12; i++) if (!inSlice.has(i)) ep[i] = nxt++;
  for (let i = 0; i < 4; i++) ep[pos[i]] = seq[i];
  return ep;
}
const SLICE_SOLVED = 11856;
// G1 holds the four middle-slice edges in the middle slice, in ANY order:
// a slice coordinate is in G1 when its combination part is 494 (the four
// positions {8, 9, 10, 11}), whatever its permutation part (0..23). The
// solved cube is the one G1 slice state with permutation 0 (11856).
const SLICE_G1_COMB = 494;

// Factorial rank of a permutation of 0..n-1 held in array a at offset o.
function permRank(a, o, n) {
  let r = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (a[o + j] < a[o + i]) c++;
    r = r * (n - i) + c;
  }
  return r;
}
function permUnrank(r, n) {
  const rest = [];
  for (let i = 0; i < n; i++) rest.push(i);
  const p = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const idx = (r / f) | 0;
    r %= f;
    p[i] = rest.splice(idx, 1)[0];
  }
  return p;
}

// ---------------------------------------------------------------------------
// Move tables and pruning tables, built once at startup by simulation and
// breadth-first search. No table is shipped; the repository stays small
// and the program deterministic (node counts, never the clock).
// ---------------------------------------------------------------------------
const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 11880, N_CP = 40320, N_UD = 40320, N_SE = 24;
// G1 moves (phase 2): quarter turns of U and D, half turns of R, L, F, B.
const G1_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

let TWIST_MOVE, FLIP_MOVE, SLICE_MOVE, CP_MOVE, UD_MOVE, SE_MOVE;
let TWIST_PRUNE, FLIP_PRUNE, SLICE_PRUNE, CP_PRUNE, UD_PRUNE, SE_PRUNE;
let tablesReady = false;

function buildMoveTables() {
  TWIST_MOVE = new Uint16Array(N_TWIST * 18);
  for (let t = 0; t < N_TWIST; t++) {
    const co = twistToCo(t);
    for (let m = 0; m < 18; m++) {
      const M = MOVES[m];
      const nc = new Array(8);
      for (let i = 0; i < 8; i++) nc[i] = (co[M.cp[i]] + M.co[i]) % 3;
      TWIST_MOVE[t * 18 + m] = twistOf(nc);
    }
  }
  FLIP_MOVE = new Uint16Array(N_FLIP * 18);
  for (let f = 0; f < N_FLIP; f++) {
    const eo = flipToEo(f);
    for (let m = 0; m < 18; m++) {
      const M = MOVES[m];
      const ne = new Array(12);
      for (let i = 0; i < 12; i++) ne[i] = (eo[M.ep[i]] + M.eo[i]) % 2;
      FLIP_MOVE[f * 18 + m] = flipOf(ne);
    }
  }
  SLICE_MOVE = new Uint16Array(N_SLICE * 18);
  for (let s = 0; s < N_SLICE; s++) {
    const ep = sliceToEp(s);
    for (let m = 0; m < 18; m++) {
      const M = MOVES[m];
      const ne = new Array(12);
      for (let i = 0; i < 12; i++) ne[i] = ep[M.ep[i]];
      SLICE_MOVE[s * 18 + m] = sliceOf(ne);
    }
  }
  CP_MOVE = new Uint16Array(N_CP * 10);
  UD_MOVE = new Uint16Array(N_UD * 10);
  SE_MOVE = new Uint8Array(N_SE * 10);
  for (let r = 0; r < N_CP; r++) {
    const cp = permUnrank(r, 8);
    for (let g = 0; g < 10; g++) {
      const M = MOVES[G1_MOVES[g]];
      const nc = new Array(8);
      for (let i = 0; i < 8; i++) nc[i] = cp[M.cp[i]];
      CP_MOVE[r * 10 + g] = permRank(nc, 0, 8);
    }
  }
  for (let r = 0; r < N_UD; r++) {
    const ep = permUnrank(r, 8);
    for (let g = 0; g < 10; g++) {
      const M = MOVES[G1_MOVES[g]];
      const ne = new Array(8);
      for (let i = 0; i < 8; i++) ne[i] = ep[M.ep[i]];
      UD_MOVE[r * 10 + g] = permRank(ne, 0, 8);
    }
  }
  for (let r = 0; r < N_SE; r++) {
    const ep = permUnrank(r, 4).map((v) => v + 8);
    for (let g = 0; g < 10; g++) {
      const M = MOVES[G1_MOVES[g]];
      const ne = new Array(4);
      // ep[] holds the four slice slots in order (slots 8..11), so the
      // move's absolute target slot M.ep[8+i] must be shifted down by 8.
      for (let i = 0; i < 4; i++) ne[i] = ep[M.ep[8 + i] - 8] - 8;
      SE_MOVE[r * 10 + g] = permRank(ne, 0, 4);
    }
  }
}

// Breadth-first distances from the solved coordinate value(s). `roots`
// is one state or an array of states at distance 0 (the slice table is
// rooted at all 24 G1 slice states: phase 1 only needs the middle edges
// in the slice, in any order).
function bfsPrune(n, nMoves, moveTable, roots) {
  const d = new Int8Array(n).fill(-1);
  const q = new Int32Array(n);
  let head = 0, tail = 0;
  for (const r of Array.isArray(roots) ? roots : [roots]) {
    if (d[r] < 0) { d[r] = 0; q[tail++] = r; }
  }
  while (head < tail) {
    const s = q[head++];
    const ds = d[s] + 1;
    const base = s * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const ns = moveTable[base + m];
      if (d[ns] < 0) { d[ns] = ds; q[tail++] = ns; }
    }
  }
  return d;
}

// Combined twist x flip pruning table (2187 x 2048 = 4,478,976 states).
// The single-coordinate tables are weak (their diameters are only 6-7,
// so IDA* barely prunes until depth 6); the combined table's diameter is
// about 9-10 and it prunes at every depth. Built once by BFS.
let TWISTFLIP_PRUNE = null;
const N_TWISTFLIP = 2187 * 2048;

export function initTables() {
  if (tablesReady) return;
  buildMoveTables();
  TWIST_PRUNE = bfsPrune(N_TWIST, 18, TWIST_MOVE, 0);
  FLIP_PRUNE = bfsPrune(N_FLIP, 18, FLIP_MOVE, 0);
  const g1SliceRoots = [];
  for (let p = 0; p < 24; p++) g1SliceRoots.push(SLICE_G1_COMB * 24 + p);
  SLICE_PRUNE = bfsPrune(N_SLICE, 18, SLICE_MOVE, g1SliceRoots);
  CP_PRUNE = bfsPrune(N_CP, 10, CP_MOVE, 0);
  UD_PRUNE = bfsPrune(N_UD, 10, UD_MOVE, 0);
  SE_PRUNE = bfsPrune(N_SE, 10, SE_MOVE, 0);
  TWISTFLIP_PRUNE = new Int8Array(N_TWISTFLIP).fill(-1);
  TWISTFLIP_PRUNE[0] = 0;
  {
    const q = new Int32Array(N_TWISTFLIP);
    let head = 0, tail = 0;
    q[tail++] = 0;
    while (head < tail) {
      const s = q[head++];
      const tw = (s / 2048) | 0, fl = s % 2048;
      const ds = TWISTFLIP_PRUNE[s] + 1;
      const tb = tw * 18, fb = fl * 18;
      for (let m = 0; m < 18; m++) {
        const ns = TWIST_MOVE[tb + m] * 2048 + FLIP_MOVE[fb + m];
        if (TWISTFLIP_PRUNE[ns] < 0) { TWISTFLIP_PRUNE[ns] = ds; q[tail++] = ns; }
      }
    }
  }
  tablesReady = true;
}

// ---------------------------------------------------------------------------
// Search. Deterministic: every limit is a node count, never a clock read.
// Phase 1 is a depth-first search to maxD1 moves, pruned by the three
// phase-1 tables and by the best solution length found so far. Every
// time it reaches G1 it runs a phase-2 IDA* (bounded by the remaining
// budget for improvement); the best total solution wins.
// ---------------------------------------------------------------------------
let nodes = 0;          // nodes visited in the current pass
let nodeLimit = 0;      // total node budget of the current pass
let callLimit = 0;      // node budget of the current phase-2 call
let aborted = false;    // total budget exhausted
let callAborted = false; // current phase-2 call exceeded its own budget
let best = null;        // best move list found
let bestLen = Infinity; // its length

// Phase-2 IDA*: from a G1 state (cp, ud, se coordinates), find a solution
// of at most `limit` G1 moves. seq2 accumulates the moves. Returns true
// when seq2 solves the cube.
function dfs2(cp, ud, se, d, limit, prevFace, seq2) {
  if (cp === 0 && ud === 0 && se === 0) return true;
  if (aborted || callAborted) return false;
  const h = Math.max(CP_PRUNE[cp], UD_PRUNE[ud], SE_PRUNE[se]);
  if (d + h > limit) return false;
  if (d >= limit) return false;
  nodes++;
  if (nodes > nodeLimit) { aborted = true; return false; }
  if (nodes > callLimit) { callAborted = true; return false; }
  for (let g = 0; g < 10; g++) {
    const m = G1_MOVES[g];
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (face === (prevFace ^ 3) && prevFace >= 3) continue; // opposite faces: one order only
    seq2.push(m);
    if (dfs2(CP_MOVE[cp * 10 + g], UD_MOVE[ud * 10 + g], SE_MOVE[se * 10 + g], d + 1, limit, face, seq2)) return true;
    seq2.pop();
    if (aborted || callAborted) return false;
  }
  return false;
}

// Phase-1 DFS. (tw, fl, sl) are the phase-1 coordinates of the working
// cube `c`; seq1 accumulates phase-1 moves. When G1 is reached, phase 2
// is tried; the search then also continues deeper from that G1 state.
function dfs1(tw, fl, sl, d, maxD1, prevFace, c, seq1) {
  if (aborted) return;
  // Phase-1 heuristic: the combined twist/flip distance to G1 (diameter
  // 9) against the slice distance (diameter 5); the larger rules.
  const h1 = Math.max(TWISTFLIP_PRUNE[tw * 2048 + fl], SLICE_PRUNE[sl]);
  if (d + h1 > maxD1) return;
  if (d + h1 >= bestLen) return; // even reaching G1 now cannot beat the best
  if (tw === 0 && fl === 0 && ((sl / 24) | 0) === SLICE_G1_COMB) {
    const cp = permRank(c.cp, 0, 8);
    const ud = permRank(c.ep, 0, 8);
    const se = permRank(c.ep, 8, 4); // ep[8..11] hold 8..11; rank over values-8 below
    // permRank above compared raw values 8..11; they rank identically to 0..3.
    const h2 = Math.max(CP_PRUNE[cp], UD_PRUNE[ud], SE_PRUNE[se]);
    if (d + h2 < bestLen) {
      const seq2 = [];
      callAborted = false;
      callLimit = nodes + 150000;
      // The last phase-1 face is phase 2's previous face, so no two
      // moves of one face (or opposite faces in reverse order) straddle
      // the phase boundary either.
      const prev2 = seq1.length === 0 ? -1 : (seq1[seq1.length - 1] / 3) | 0;
      if (dfs2(cp, ud, se, 0, bestLen - d - 1, prev2, seq2)) {
        best = seq1.concat(seq2);
        bestLen = best.length;
      }
      callAborted = false;
    }
    if (aborted) return;
  }
  if (d >= maxD1) return;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (face === (prevFace ^ 3) && prevFace >= 3) continue;
    const ntw = TWIST_MOVE[tw * 18 + m];
    const nfl = FLIP_MOVE[fl * 18 + m];
    const nsl = SLICE_MOVE[sl * 18 + m];
    applyMoveToCube(c, MOVES[m]);
    seq1.push(m);
    nodes++;
    if (nodes > nodeLimit) aborted = true;
    if (!aborted) dfs1(ntw, nfl, nsl, d + 1, maxD1, face, c, seq1);
    seq1.pop();
    applyMoveToCube(c, MOVES[INV[m]]);
    if (aborted) return;
  }
}

/**
 * Solves one cube. Returns the move list (array of move numbers), or null
 * when no solution was found within the node budgets. The search is fully
 * deterministic: node counts only, no clock, no randomness.
 *
 * Structure: iterative deepening on the phase-1 depth (IDA*). A single
 * depth-first dive to the phase-1 cap would spend the whole budget in
 * the first few branches before ever trying a shallow move, so each
 * phase-1 depth is searched in its own pass, shallow first; the
 * branch-and-bound on the best total length found so far prunes the
 * deeper passes. opts: { nodeBudget } — nodes for the main pass
 * (default 1,500,000); the fallback pass gets twice that.
 */
export function solveCube(cube, opts = {}) {
  initTables();
  const budget = opts.nodeBudget ?? 1500000;
  const work = { cp: cube.cp.slice(), co: cube.co.slice(), ep: cube.ep.slice(), eo: cube.eo.slice() };
  const tw0 = twistOf(cube.co), fl0 = flipOf(cube.eo), sl0 = sliceOf(cube.ep);
  const h1min = Math.max(TWISTFLIP_PRUNE[tw0 * 2048 + fl0], SLICE_PRUNE[sl0]);
  nodes = 0; aborted = false; callAborted = false;
  nodeLimit = budget;
  best = null; bestLen = 23; // main pass: accept solutions of at most 22 moves
  for (let d1 = h1min; d1 <= 12 && !aborted; d1++) {
    dfs1(tw0, fl0, sl0, 0, d1, -1, work, []);
    // A deeper phase 1 costs at least d1+1 moves in total, so once the
    // best is that short no deeper pass can improve it.
    if (best !== null && d1 + 1 >= bestLen) break;
  }
  if (best !== null) return best;
  // Fallback pass: phase 1 to depth 14, accept solutions of at most 26.
  nodes = 0; aborted = false; callAborted = false;
  nodeLimit = budget * 2;
  best = null; bestLen = 27;
  for (let d1 = h1min; d1 <= 14 && !aborted; d1++) {
    dfs1(tw0, fl0, sl0, 0, d1, -1, work, []);
    if (best !== null && d1 + 1 >= bestLen) break;
  }
  return best;
}

// Exposed for tests: node count of the last solveCube call.
export function lastNodeCount() { return nodes; }

// Test/debugging exports (harmless in the shipped entry): the coordinate
// functions and the built tables, so tests can check them against the
// cubie model directly.
export { twistOf, flipOf, sliceOf, permRank, permUnrank, SLICE_SOLVED, G1_MOVES, MOVES };
export function debugTables() {
  initTables();
  return { TWIST_MOVE, FLIP_MOVE, SLICE_MOVE, CP_MOVE, UD_MOVE, SE_MOVE, TWIST_PRUNE, FLIP_PRUNE, SLICE_PRUNE, CP_PRUNE, UD_PRUNE, SE_PRUNE, TWISTFLIP_PRUNE };
}
