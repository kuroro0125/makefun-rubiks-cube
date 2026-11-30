// Rubik's Cube solver — Kociemba two-phase with multi-start phase 1 and
// 3-axis search. Written fresh for make.fun rubiks-cube-solver-01-run-20261129.
// Node 22, no dependencies, deterministic: every budget is a node count,
// never the wall clock. Reads /input/<id>/cube.txt, writes
// /output/<id>/solution.txt for every instance directory found.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

// ---------------------------------------------------------------------------
// 1. Facelet model (3D) — used to derive the cubie move tables by probing,
//    and to verify solutions. Faces in Kociemba order U R F D L B.
// ---------------------------------------------------------------------------
const FACES = 'URFDLB';
const FACE_N = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];

// Position of facelet (face f, row r, col c) from the net in the kit rules:
// U's picture has F at the bottom, D's picture has F at the top, side
// faces are seen from outside with U up.
function faceletPos(f, r, c) {
  if (f === 0) return [c - 1, 1, r - 1];       // U
  if (f === 1) return [1, 1 - r, 1 - c];       // R (seen from +x, right is -z)
  if (f === 2) return [c - 1, 1 - r, 1];       // F
  if (f === 3) return [c - 1, -1, 1 - r];      // D
  if (f === 4) return [-1, 1 - r, c - 1];      // L (seen from -x, right is +z)
  return [1 - c, 1 - r, -1];                   // B
}

// Clockwise quarter turn of face f, seen from outside: rotation by -90
// degrees about the face's outward normal.
function rotFace(f, v) {
  const [x, y, z] = v;
  if (f === 0) return [-z, y, x];    // U: -90 about +y
  if (f === 1) return [x, z, -y];    // R: -90 about +x
  if (f === 2) return [y, -x, z];    // F: -90 about +z
  if (f === 3) return [z, y, -x];    // D: +90 about +y
  if (f === 4) return [x, -z, y];    // L: +90 about +x
  return [-y, x, z];                 // B: +90 about +z
}

// Whole-cube rotations used for the extra search axes.
function rotZneg(v) { const [x, y, z] = v; return [y, -x, z]; }  // -90 about z
function rotXneg(v) { const [x, y, z] = v; return [x, z, -y]; }  // -90 about x

const POS_KEY = (p, n) => p[0] + ',' + p[1] + ',' + p[2] + '|' + n[0] + ',' + n[1] + ',' + n[2];
const FACELET_INDEX = new Map();
for (let f = 0; f < 6; f++)
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 3; c++)
      FACELET_INDEX.set(POS_KEY(faceletPos(f, r, c), FACE_N[f]), f * 9 + r * 3 + c);

// faceletPerm[f]: newString[newIdx] = oldString[perm[newIdx]] for a
// clockwise quarter turn of face f.
function buildFaceletPerms() {
  const perms = [];
  for (let f = 0; f < 6; f++) {
    const perm = new Array(54);
    const axis = FACE_N[f];
    const sign = axis[0] + axis[1] + axis[2]; // the nonzero component (+1/-1)
    const ax = axis[0] !== 0 ? 0 : axis[1] !== 0 ? 1 : 2;
    for (let i = 0; i < 54; i++) {
      const ff = Math.floor(i / 9), rr = Math.floor((i % 9) / 3), cc = i % 3;
      const p = faceletPos(ff, rr, cc), n = FACE_N[ff];
      let np = p, nn = n;
      if (p[ax] === sign) { np = rotFace(f, p); nn = rotFace(f, n); }
      perm[FACELET_INDEX.get(POS_KEY(np, nn))] = i;
    }
    perms.push(perm);
  }
  return perms;
}
const FACELET_PERM = buildFaceletPerms();
const SOLVED = 'UUUUUUUUURRRRRRRRRFFFFFFFFFDDDDDDDDDLLLLLLLLLBBBBBBBBB';

function applyFaceletMove(str, f) {
  const perm = FACELET_PERM[f], out = new Array(54);
  for (let i = 0; i < 54; i++) out[i] = str[perm[i]];
  return out.join('');
}
function applyFaceletMoves(str, moves) {
  // moves: array of [face, amount] with amount 1..3 clockwise quarters.
  let s = str;
  for (const [f, a] of moves) for (let k = 0; k < a; k++) s = applyFaceletMove(s, f);
  return s;
}
const MOVE_NAMES = [];
for (let f = 0; f < 6; f++) for (const suf of ['', '2', "'"]) MOVE_NAMES.push(FACES[f] + suf);

// Parse "U R2 F'" into [face, amount] pairs; amount = clockwise quarters.
function parseMoves(text) {
  const out = [];
  for (const tok of text.trim().split(/\s+/)) {
    if (!tok) continue;
    const f = FACES.indexOf(tok[0]);
    if (f < 0) continue;
    out.push([f, tok.length === 1 ? 1 : tok[1] === '2' ? 2 : 3]);
  }
  return out;
}
function movesToString(moves) {
  return moves.map(([f, a]) => FACES[f] + (a === 1 ? '' : a === 2 ? '2' : "'")).join(' ');
}

// ---------------------------------------------------------------------------
// 2. Cubie model. Corner/edge facelet tables derived from the net diagram:
//    corner = [U/D facelet, then the other two]; edge = [primary facelet,
//    secondary]. Corner colours URF UFL ULB UBR DFR DLF DBL DRB; edges
//    UR UF UL UB DR DF DL DB FR FL BL BR.
// ---------------------------------------------------------------------------
const CF = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [CF('U', 9), CF('R', 1), CF('F', 3)], [CF('U', 7), CF('F', 1), CF('L', 3)],
  [CF('U', 1), CF('L', 1), CF('B', 3)], [CF('U', 3), CF('B', 1), CF('R', 3)],
  [CF('D', 3), CF('F', 9), CF('R', 7)], [CF('D', 1), CF('L', 9), CF('F', 7)],
  [CF('D', 7), CF('B', 9), CF('L', 7)], [CF('D', 9), CF('R', 9), CF('B', 7)],
];
const EDGE_FACELET = [
  [CF('U', 6), CF('R', 2)], [CF('U', 8), CF('F', 2)], [CF('U', 4), CF('L', 2)], [CF('U', 2), CF('B', 2)],
  [CF('D', 6), CF('R', 8)], [CF('D', 2), CF('F', 8)], [CF('D', 4), CF('L', 8)], [CF('D', 8), CF('B', 8)],
  [CF('F', 6), CF('R', 4)], [CF('F', 4), CF('L', 6)], [CF('B', 6), CF('L', 4)], [CF('B', 4), CF('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
const CORNER_BY_SET = new Map(CORNER_COLOR.map((s, i) => [[...s].sort().join(''), i]));
const EDGE_BY_SET = new Map(EDGE_COLOR.map((s, i) => [[...s].sort().join(''), i]));

// Facelet string -> cubie state {cp, co, ep, eo}. Orientation: corner
// twist = index of the U/D sticker among the corner's 3 facelets; edge
// flip = 0 iff the piece's own primary colour (U/D, or F/B for middle
// pieces) sits on the position's primary facelet.
function faceletsToCubie(s) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const t = CORNER_FACELET[i];
    const letters = [s[t[0]], s[t[1]], s[t[2]]];
    cp[i] = CORNER_BY_SET.get([...letters].sort().join(''));
    co[i] = letters.findIndex((ch) => ch === 'U' || ch === 'D');
  }
  for (let i = 0; i < 12; i++) {
    const t = EDGE_FACELET[i];
    const letters = [s[t[0]], s[t[1]]];
    const piece = EDGE_BY_SET.get([...letters].sort().join(''));
    ep[i] = piece;
    eo[i] = letters[0] === EDGE_COLOR[piece][0] ? 0 : 1;
  }
  return { cp, co, ep, eo };
}
function cubieToFacelets(st) {
  const s = new Array(54).fill('?');
  for (let i = 0; i < 8; i++) {
    const cols = CORNER_COLOR[st.cp[i]];
    const t = CORNER_FACELET[i], o = st.co[i];
    // facelet t[j] shows the colour that sits there: rotate the piece's
    // colours by the twist so the U/D colour lands at t[o].
    for (let j = 0; j < 3; j++) s[t[j]] = cols[(j - o + 3) % 3];
  }
  for (let i = 0; i < 12; i++) {
    const cols = EDGE_COLOR[st.ep[i]];
    const t = EDGE_FACELET[i];
    s[t[0]] = st.eo[i] === 0 ? cols[0] : cols[1];
    s[t[1]] = st.eo[i] === 0 ? cols[1] : cols[0];
  }
  // Centres: fixed.
  for (let f = 0; f < 6; f++) s[f * 9 + 4] = FACES[f];
  return s.join('');
}
function cubeLawsOk(st) {
  let twist = 0, flip = 0, cpar = 0, epar = 0;
  for (let i = 0; i < 8; i++) twist += st.co[i];
  for (let i = 0; i < 12; i++) flip += st.eo[i];
  for (let i = 0; i < 8; i++) for (let j = i + 1; j < 8; j++) if (st.cp[j] < st.cp[i]) cpar ^= 1;
  for (let i = 0; i < 12; i++) for (let j = i + 1; j < 12; j++) if (st.ep[j] < st.ep[i]) epar ^= 1;
  return twist % 3 === 0 && flip % 2 === 0 && cpar === epar;
}

// A cubie move: newCp[i] = cp[m.cp[i]], newCo[i] = (co[m.cp[i]] + m.co[i]) % 3,
// same pattern for edges with xor for orientation.
function applyCubieMove(st, m) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = st.cp[m.cp[i]]; co[i] = (st.co[m.cp[i]] + m.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = st.ep[m.ep[i]]; eo[i] = st.eo[m.ep[i]] ^ m.eo[i]; }
  return { cp, co, ep, eo };
}
function composeMoves(a, b) {
  // apply a, then b.
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = a.cp[b.cp[i]]; co[i] = (a.co[b.cp[i]] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = a.ep[b.ep[i]]; eo[i] = a.eo[b.ep[i]] ^ b.eo[i]; }
  return { cp, co, ep, eo };
}
const SOLVED_CUBIE = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
  ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };

// Probe the six base moves from the 3D facelet model, then build the 18.
function buildCubieMoves() {
  const base = [];
  for (let f = 0; f < 6; f++) {
    const st = faceletsToCubie(applyFaceletMove(SOLVED, f));
    base.push({ cp: st.cp.slice(), co: st.co.slice(), ep: st.ep.slice(), eo: st.eo.slice() });
  }
  const moves = [];
  for (let f = 0; f < 6; f++) {
    const m1 = base[f];
    const m2 = composeMoves(m1, m1);
    const m3 = composeMoves(m2, m1);
    moves.push(m1, m2, m3);
  }
  return moves;
}
const CUBIE_MOVES = buildCubieMoves();
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16]; // U U2 U' D D2 D' R2 L2 F2 B2
const MOVE_FACE = []; // face index per move 0..17
for (let f = 0; f < 6; f++) for (let v = 0; v < 3; v++) MOVE_FACE.push(f);

// ---------------------------------------------------------------------------
// 3. Coordinates and their move tables (built by probing representative
//    states, never copied from a published table).
// ---------------------------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOM = [];
for (let n = 0; n <= 12; n++) {
  BINOM.push([]);
  for (let k = 0; k <= 12; k++) BINOM[n][k] = (k > n || k < 0) ? 0 : (k === 0 || k === n) ? 1 : BINOM[n - 1][k - 1] + BINOM[n - 1][k];
}
function permRank(p) {
  let r = 0;
  const n = p.length;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    r += c * FACT[n - 1 - i];
  }
  return r;
}
function permUnrank(rank, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const p = [];
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const idx = Math.floor(rank / f);
    rank %= f;
    p.push(avail.splice(idx, 1)[0]);
  }
  return p;
}
function twistOf(st) {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + st.co[i];
  return t;
}
function flipOf(st) {
  let t = 0;
  for (let i = 0; i < 11; i++) t = t * 2 + st.eo[i];
  return t;
}
function sliceOf(st) {
  // Combination rank of the slots holding the 4 middle-slice edges, with
  // slots relabelled (s -> 11 - s) so the solved combination {8,9,10,11}
  // has rank 0 — the phase-1 goal.
  const slots = [];
  for (let i = 0; i < 12; i++) if (st.ep[i] >= 8) slots.push(11 - i);
  slots.sort((a, b) => a - b);
  return BINOM[slots[0]][1] + BINOM[slots[1]][2] + BINOM[slots[2]][3] + BINOM[slots[3]][4];
}
function sliceUnrank(rank) {
  // Inverse of sliceOf: returns the original slot numbers, ascending.
  let s3 = 3;
  while (s3 + 1 <= 11 && BINOM[s3 + 1][4] <= rank) s3++;
  rank -= BINOM[s3][4];
  let s2 = 2;
  while (s2 + 1 < s3 && BINOM[s2 + 1][3] <= rank) s2++;
  rank -= BINOM[s2][3];
  let s1 = 1;
  while (s1 + 1 < s2 && BINOM[s1 + 1][2] <= rank) s1++;
  rank -= BINOM[s1][2];
  const s0 = rank;
  return [11 - s3, 11 - s2, 11 - s1, 11 - s0];
}
function cpRankOf(st) { return permRank(st.cp); }
function ep8RankOf(st) {
  const seq = [];
  for (let i = 0; i < 12; i++) if (st.ep[i] < 8) seq.push(st.ep[i]);
  return permRank(seq);
}
function seRankOf(st) {
  const seq = [];
  for (let i = 0; i < 12; i++) if (st.ep[i] >= 8) seq.push(st.ep[i] - 8);
  return permRank(seq);
}
function blankCubie() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function twistRep(t) {
  const st = blankCubie();
  let sum = 0;
  for (let i = 6; i >= 0; i--) { st.co[i] = t % 3; sum += st.co[i]; t = Math.floor(t / 3); }
  st.co[7] = (3 - (sum % 3)) % 3;
  return st;
}
function flipRep(f) {
  const st = blankCubie();
  let sum = 0;
  for (let i = 10; i >= 0; i--) { st.eo[i] = f % 2; sum += st.eo[i]; f = Math.floor(f / 2); }
  st.eo[11] = sum % 2;
  return st;
}
function sliceRep(s) {
  const st = blankCubie();
  const slots = sliceUnrank(s);
  const slotSet = new Set(slots);
  let si = 0, ui = 0;
  for (let i = 0; i < 12; i++) st.ep[i] = slotSet.has(i) ? 8 + si++ : ui++;
  return st;
}
function cpRep(r) { const st = blankCubie(); st.cp = permUnrank(r, 8); return st; }
function ep8Rep(r) {
  const st = blankCubie();
  const perm = permUnrank(r, 8);
  for (let i = 0; i < 8; i++) st.ep[i] = perm[i];
  for (let i = 8; i < 12; i++) st.ep[i] = i;
  return st;
}
function seRep(r) {
  const st = blankCubie();
  const perm = permUnrank(r, 4);
  for (let i = 0; i < 8; i++) st.ep[i] = i;
  for (let i = 8; i < 12; i++) st.ep[i] = 8 + perm[i - 8];
  return st;
}
function buildMoveTable(size, repFn, coordFn, moveIdxs) {
  const tab = new Array(size);
  for (let v = 0; v < size; v++) {
    const row = new Array(moveIdxs.length);
    const st = repFn(v);
    for (let mi = 0; mi < moveIdxs.length; mi++) row[mi] = coordFn(applyCubieMove(st, CUBIE_MOVES[moveIdxs[mi]]));
    tab[v] = row;
  }
  return tab;
}
const ALL18 = []; for (let i = 0; i < 18; i++) ALL18.push(i);
let TWIST_MOVE, FLIP_MOVE, SLICE_MOVE, CP_MOVE2, EP8_MOVE2, SE_MOVE2;
function buildCoordTables() {
  TWIST_MOVE = buildMoveTable(2187, twistRep, twistOf, ALL18);
  FLIP_MOVE = buildMoveTable(2048, flipRep, flipOf, ALL18);
  SLICE_MOVE = buildMoveTable(495, sliceRep, sliceOf, ALL18);
  CP_MOVE2 = buildMoveTable(40320, cpRep, cpRankOf, P2_MOVES);
  EP8_MOVE2 = buildMoveTable(40320, ep8Rep, ep8RankOf, P2_MOVES);
  SE_MOVE2 = buildMoveTable(24, seRep, seRankOf, P2_MOVES);
}

// ---------------------------------------------------------------------------
// 4. Pruning tables by BFS from the solved coordinate.
// ---------------------------------------------------------------------------
function bfsPrune(sizeA, sizeB, moveA, moveB, nMoves) {
  const total = sizeA * sizeB;
  const dist = new Int8Array(total).fill(-1);
  dist[0] = 0;
  const queue = new Int32Array(total);
  let head = 0, tail = 0;
  queue[tail++] = 0;
  let maxd = 0;
  while (head < tail) {
    const cur = queue[head++];
    const a = Math.floor(cur / sizeB), b = cur % sizeB;
    const d = dist[cur];
    for (let m = 0; m < nMoves; m++) {
      const na = moveA[a][m], nb = moveB[b][m];
      const ni = na * sizeB + nb;
      if (dist[ni] < 0) {
        dist[ni] = d + 1;
        if (d + 1 > maxd) maxd = d + 1;
        queue[tail++] = ni;
      }
    }
  }
  return { dist, maxd };
}
let PRUNE_ST, PRUNE_SF, PRUNE_CPSE, PRUNE_EPSE;
function buildPruningTables() {
  PRUNE_ST = bfsPrune(495, 2187, SLICE_MOVE, TWIST_MOVE, 18);
  PRUNE_SF = bfsPrune(495, 2048, SLICE_MOVE, FLIP_MOVE, 18);
  PRUNE_CPSE = bfsPrune(40320, 24, CP_MOVE2, SE_MOVE2, 10);
  PRUNE_EPSE = bfsPrune(40320, 24, EP8_MOVE2, SE_MOVE2, 10);
}
function h1(tw, fl, sl) {
  const a = PRUNE_ST.dist[sl * 2187 + tw];
  const b = PRUNE_SF.dist[sl * 2048 + fl];
  return a > b ? a : b;
}
function h2(cp, ep8, se) {
  const a = PRUNE_CPSE.dist[cp * 24 + se];
  const b = PRUNE_EPSE.dist[ep8 * 24 + se];
  return a > b ? a : b;
}

// ---------------------------------------------------------------------------
// 5. Search. Node budgets only — never the clock (determinism gate).
// ---------------------------------------------------------------------------
const OPP = [3, 4, 5, 0, 1, 2];
function moveAllowed(face, prevFace) {
  if (prevFace < 0) return true;
  if (face === prevFace) return false;
  if (face === OPP[prevFace] && face < prevFace) return false;
  return true;
}

// Phase 1: IDA* for the optimal phase-1 depth.
function p1dfs(tw, fl, sl, depth, bound, prevFace, path, counter) {
  if (counter.nodes >= counter.limit) return { found: false, next: Infinity, aborted: true };
  counter.nodes++;
  const h = h1(tw, fl, sl);
  const f = depth + h;
  if (f > bound) return { found: false, next: f };
  if (h === 0) return { found: true, moves: path.slice() };
  let next = Infinity;
  for (let m = 0; m < 18; m++) {
    const face = MOVE_FACE[m];
    if (!moveAllowed(face, prevFace)) continue;
    path.push(m);
    const r = p1dfs(TWIST_MOVE[tw][m], FLIP_MOVE[fl][m], SLICE_MOVE[sl][m], depth + 1, bound, face, path, counter);
    path.pop();
    if (r.found || r.aborted) return r;
    if (r.next < next) next = r.next;
  }
  return { found: false, next };
}
function phase1Optimal(tw, fl, sl, counter) {
  let bound = h1(tw, fl, sl);
  for (let guard = 0; guard < 40; guard++) {
    const r = p1dfs(tw, fl, sl, 0, bound, -1, [], counter);
    if (r.found) return r.moves;
    if (r.aborted) return null;
    bound = r.next;
  }
  return null;
}

// Enumerate phase-1 prefixes of exact depth `depth` ending in G1, up to cap.
function enumeratePrefixes(tw, fl, sl, depth, cap, counter, out) {
  function dfs(tw2, fl2, sl2, prevFace, path) {
    if (out.length >= cap || counter.nodes >= counter.limit) return;
    counter.nodes++;
    const h = h1(tw2, fl2, sl2);
    if (h > depth - path.length) return;
    if (path.length === depth) {
      if (h === 0) out.push(path.slice());
      return;
    }
    for (let m = 0; m < 18; m++) {
      const face = MOVE_FACE[m];
      if (!moveAllowed(face, prevFace)) continue;
      path.push(m);
      dfs(TWIST_MOVE[tw2][m], FLIP_MOVE[fl2][m], SLICE_MOVE[sl2][m], face, path);
      path.pop();
      if (out.length >= cap || counter.nodes >= counter.limit) return;
    }
  }
  dfs(tw, fl, sl, -1, []);
}

// Phase 2: IDA* over the 10 G1 moves, children in ascending-h order.
function p2dfs(cp, ep8, se, depth, bound, prevFace, path, counter) {
  if (counter.nodes >= counter.limit) { counter.hitAxis = true; return -1; }
  if (counter.nodes >= counter.callLimit) return -1;
  counter.nodes++;
  const h = h2(cp, ep8, se);
  const f = depth + h;
  if (f > bound) return f;
  if (h === 0) return true;
  const kids = [];
  for (let mi = 0; mi < 10; mi++) {
    const m = P2_MOVES[mi];
    const face = MOVE_FACE[m];
    if (!moveAllowed(face, prevFace)) continue;
    const ncp = CP_MOVE2[cp][mi], nep = EP8_MOVE2[ep8][mi], nse = SE_MOVE2[se][mi];
    kids.push([h2(ncp, nep, nse), mi, ncp, nep, nse, face]);
  }
  kids.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let next = Infinity;
  for (const k of kids) {
    path.push(k[1]);
    const r = p2dfs(k[2], k[3], k[4], depth + 1, bound, k[5], path, counter);
    if (r === true) return true;
    if (r === -1) { path.pop(); return -1; }
    if (r < next) next = r;
    path.pop();
  }
  return next;
}
function phase2Solve(cp, ep8, se, perPrefixCap, counter, maxLen) {
  counter.callLimit = counter.nodes + perPrefixCap;
  let bound = h2(cp, ep8, se);
  const path = [];
  for (let guard = 0; guard < 40; guard++) {
    if (bound > maxLen) return null; // cannot beat the incumbent any more
    const r = p2dfs(cp, ep8, se, 0, bound, -1, path, counter);
    if (r === true) return path.slice();
    if (r === -1) return null;
    bound = r;
  }
  return null;
}

function mergeMoves(moves) {
  const out = [];
  for (const [f, a] of moves) {
    const top = out[out.length - 1];
    if (top && top[0] === f) {
      const na = (top[1] + a) % 4;
      if (na === 0) out.pop();
      else top[1] = na;
    } else out.push([f, a]);
  }
  return out;
}

// Conjugate a facelet string by a whole-cube rotation: stickers rotate AND
// colour letters are renamed, so the result is a valid cube state whose
// U/D axis is the original cube's chosen axis. Returns the conjugated
// string and backMap: conjugated face index -> original face index.
function conjugate(facelets, rot) {
  const faceMap = {};
  for (let f = 0; f < 6; f++) {
    const rn = rot(FACE_N[f]);
    const nf = FACE_N.findIndex((n) => n[0] === rn[0] && n[1] === rn[1] && n[2] === rn[2]);
    faceMap[FACES[f]] = FACES[nf];
  }
  const rotInv = (v) => rot(rot(rot(v)));
  const backMap = [];
  for (let f = 0; f < 6; f++) {
    const rn = rotInv(FACE_N[f]);
    backMap.push(FACE_N.findIndex((n) => n[0] === rn[0] && n[1] === rn[1] && n[2] === rn[2]));
  }
  const out = new Array(54);
  for (let i = 0; i < 54; i++) {
    const f = Math.floor(i / 9), r = Math.floor((i % 9) / 3), c = i % 3;
    const np = rot(faceletPos(f, r, c)), nn = rot(FACE_N[f]);
    out[FACELET_INDEX.get(POS_KEY(np, nn))] = faceMap[facelets[i]];
  }
  return { facelets: out.join(''), backMap };
}

const MAX_PREFIXES = 500;
const MAX_P1_DEPTH = 13;
const PER_PREFIX_CAP = 800000;
const PER_AXIS_BUDGET = 2000000;
const PER_CUBE_BUDGET = 6000000;

function solveAxis(st, counter, bestLen) {
  const tw = twistOf(st), fl = flipOf(st), sl = sliceOf(st);
  const opt = phase1Optimal(tw, fl, sl, counter);
  if (!opt) return null;
  let best = null;
  const curBest = () => (best ? best.len : bestLen);
  // Seed the incumbent with the optimal-prefix completion.
  let s2 = st;
  for (const m of opt) s2 = applyCubieMove(s2, CUBIE_MOVES[m]);
  const p0 = phase2Solve(cpRankOf(s2), ep8RankOf(s2), seRankOf(s2), PER_PREFIX_CAP, counter, 30);
  if (p0) {
    const moves = opt.map((m) => [MOVE_FACE[m], (m % 3) + 1])
      .concat(p0.map((mi) => { const mv = P2_MOVES[mi]; return [MOVE_FACE[mv], (mv % 3) + 1]; }));
    best = { moves, len: moves.length };
  }
  if (counter.hitAxis) return best;
  let tried = 0;
  const maxDepth = Math.min(MAX_P1_DEPTH, opt.length + 3);
  for (let d = opt.length; d <= maxDepth && tried < MAX_PREFIXES; d++) {
    const prefs = [];
    enumeratePrefixes(tw, fl, sl, d, MAX_PREFIXES - tried, counter, prefs);
    for (const pref of prefs) {
      tried++;
      if (counter.nodes >= counter.limit) return best;
      let s3 = st;
      for (const m of pref) s3 = applyCubieMove(s3, CUBIE_MOVES[m]);
      const cp = cpRankOf(s3), ep8 = ep8RankOf(s3), se = seRankOf(s3);
      if (pref.length + h2(cp, ep8, se) >= curBest()) continue;
      const p2 = phase2Solve(cp, ep8, se, PER_PREFIX_CAP, counter, curBest() - pref.length - 1);
      if (counter.hitAxis) return best;
      if (!p2) continue;
      const total = pref.length + p2.length;
      if (total < curBest()) {
        const moves = pref.map((m) => [MOVE_FACE[m], (m % 3) + 1])
          .concat(p2.map((mi) => { const mv = P2_MOVES[mi]; return [MOVE_FACE[mv], (mv % 3) + 1]; }));
        best = { moves, len: total };
      }
    }
    if (counter.nodes >= counter.limit) break;
  }
  return best;
}

function solveCube(facelets, counter) {
  const init = faceletsToCubie(facelets);
  let best = null; // {moves, len} in original face letters
  const axes = [
    { rot: null },
    { rot: rotZneg }, // UD axis of conjugated cube = original L/R axis
    { rot: rotXneg }, // UD axis of conjugated cube = original F/B axis
  ];
  for (const axis of axes) {
    counter.limit = Math.min(PER_CUBE_BUDGET, counter.nodes + PER_AXIS_BUDGET);
    counter.hitAxis = false;
    let st = init;
    let backMap = null;
    if (axis.rot) {
      const conj = conjugate(facelets, axis.rot);
      st = faceletsToCubie(conj.facelets);
      backMap = conj.backMap;
    }
    const res = solveAxis(st, counter, best ? best.len : Infinity);
    if (res) {
      let moves = res.moves;
      if (backMap) moves = moves.map(([f, a]) => [backMap[f], a]);
      const merged = mergeMoves(moves);
      if (!best || merged.length < best.len) best = { moves: merged, raw: moves, len: merged.length };
    }
    if (counter.nodes >= PER_CUBE_BUDGET) break;
  }
  return best;
}

// ---------------------------------------------------------------------------
// 6. Driver.
// ---------------------------------------------------------------------------
function main() {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) { selfTest(); return; }
  const inputDir = args[0] || process.env.MAKEFUN_INPUT_DIR || '/input';
  const outputDir = args[1] || process.env.MAKEFUN_OUTPUT_DIR || '/output';
  buildCoordTables();
  buildPruningTables();
  const ids = fs.readdirSync(inputDir).filter((d) => /^i\d+$/.test(d)).sort();
  for (const id of ids) {
    const cube = fs.readFileSync(path.join(inputDir, id, 'cube.txt'), 'utf8').trim();
    const counter = { nodes: 0, limit: PER_CUBE_BUDGET, hitAxis: false, callLimit: Infinity };
    const best = solveCube(cube, counter);
    let text = '';
    if (best) {
      if (applyFaceletMoves(cube, best.moves) === SOLVED) text = movesToString(best.moves);
      else if (applyFaceletMoves(cube, best.raw) === SOLVED) text = movesToString(best.raw);
      else text = movesToString(best.raw); // format-valid fallback (scores 0)
    }
    fs.mkdirSync(path.join(outputDir, id), { recursive: true });
    fs.writeFileSync(path.join(outputDir, id, 'solution.txt'), text + '\n');
  }
}

// ---------------------------------------------------------------------------
// 7. Self-test (only with --self-test; inert in the graded run).
// ---------------------------------------------------------------------------
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function randomScramble(rng, len) {
  const moves = [];
  let prevFace = -1;
  for (let i = 0; i < len; i++) {
    let f;
    do { f = Math.floor(rng() * 6); } while (f === prevFace);
    prevFace = f;
    moves.push([f, 1 + Math.floor(rng() * 3)]);
  }
  return moves;
}
function assert(cond, msg) { if (!cond) throw new Error('SELF-TEST FAIL: ' + msg); }
function selfTest() {
  console.log('building tables...');
  let t0 = Date.now();
  buildCoordTables();
  console.log('coord tables: ' + (Date.now() - t0) + 'ms');
  t0 = Date.now();
  buildPruningTables();
  console.log('pruning tables: ' + (Date.now() - t0) + 'ms, maxd ST=' + PRUNE_ST.maxd +
    ' SF=' + PRUNE_SF.maxd + ' CPSE=' + PRUNE_CPSE.maxd + ' EPSE=' + PRUNE_EPSE.maxd);
  // Move orders.
  const U = [[0, 1]], RU = [[1, 1], [0, 1]], SEXY = [[1, 1], [0, 1], [1, 3], [0, 3]];
  let s = SOLVED;
  for (let i = 0; i < 4; i++) s = applyFaceletMoves(s, U);
  assert(s === SOLVED, 'U order 4');
  s = SOLVED;
  for (let i = 0; i < 105; i++) s = applyFaceletMoves(s, RU);
  assert(s === SOLVED, 'R U order 105');
  s = SOLVED;
  for (let i = 0; i < 6; i++) s = applyFaceletMoves(s, SEXY);
  assert(s === SOLVED, 'sexy move order 6');
  console.log('move orders ok');
  // Round-trips + cube laws on random scrambles.
  const rng = mulberry32(20261130);
  for (let i = 0; i < 300; i++) {
    const scr = randomScramble(rng, 16 + Math.floor(rng() * 3));
    const fs1 = applyFaceletMoves(SOLVED, scr);
    const cb = faceletsToCubie(fs1);
    assert(cubeLawsOk(cb), 'cube laws after scramble ' + i);
    assert(cubieToFacelets(cb) === fs1, 'cubie<->facelet round-trip ' + i);
  }
  console.log('round-trips ok (300 scrambles)');
  // Coordinate round-trips.
  for (let i = 0; i < 50; i++) {
    const t = Math.floor(rng() * 2187), f = Math.floor(rng() * 2048),
      sl = Math.floor(rng() * 495), cp = Math.floor(rng() * 40320),
      ep = Math.floor(rng() * 40320), se = Math.floor(rng() * 24);
    assert(twistOf(twistRep(t)) === t, 'twist rep');
    assert(flipOf(flipRep(f)) === f, 'flip rep');
    assert(sliceOf(sliceRep(sl)) === sl, 'slice rep');
    assert(cpRankOf(cpRep(cp)) === cp, 'cp rep');
    assert(ep8RankOf(ep8Rep(ep)) === ep, 'ep8 rep');
    assert(seRankOf(seRep(se)) === se, 'se rep');
  }
  console.log('coordinate round-trips ok');
  // Pruning-table consistency on sampled states (each table separately:
  // the max of two distances need not satisfy the one-step identity).
  for (let i = 0; i < 200; i++) {
    const scr = randomScramble(rng, 8 + Math.floor(rng() * 8));
    const cb = faceletsToCubie(applyFaceletMoves(SOLVED, scr));
    const tw = twistOf(cb), fl = flipOf(cb), sl = sliceOf(cb);
    const dST = PRUNE_ST.dist[sl * 2187 + tw];
    const dSF = PRUNE_SF.dist[sl * 2048 + fl];
    if (dST > 0) {
      let minN = 99;
      for (let m = 0; m < 18; m++) {
        const nh = PRUNE_ST.dist[SLICE_MOVE[sl][m] * 2187 + TWIST_MOVE[tw][m]];
        if (nh < minN) minN = nh;
      }
      assert(dST === 1 + minN, 'pruneST consistency (d=' + dST + ' minN=' + minN + ')');
    }
    if (dSF > 0) {
      let minN = 99;
      for (let m = 0; m < 18; m++) {
        const nh = PRUNE_SF.dist[SLICE_MOVE[sl][m] * 2048 + FLIP_MOVE[fl][m]];
        if (nh < minN) minN = nh;
      }
      assert(dSF === 1 + minN, 'pruneSF consistency (d=' + dSF + ' minN=' + minN + ')');
    }
  }
  console.log('pruning consistency ok (200 states)');
  // Conjugation: laws hold, solve maps back.
  for (let i = 0; i < 5; i++) {
    const scr = randomScramble(rng, 17);
    const fs1 = applyFaceletMoves(SOLVED, scr);
    for (const rot of [rotZneg, rotXneg]) {
      const conj = conjugate(fs1, rot);
      const cb = faceletsToCubie(conj.facelets);
      assert(cubeLawsOk(cb), 'conjugated cube laws');
      assert(cubieToFacelets(cb) === conj.facelets, 'conjugated round-trip');
    }
  }
  console.log('conjugation ok');
  // Solve 10 random cubes; verify at the facelet level; report lengths.
  let totalLen = 0, worst = 0, totalMs = 0, totalNodes = 0;
  for (let i = 0; i < 10; i++) {
    const len = 16 + Math.floor(rng() * 3);
    const scr = randomScramble(rng, len);
    const fs1 = applyFaceletMoves(SOLVED, scr);
    const counter = { nodes: 0, limit: PER_CUBE_BUDGET, hitAxis: false, callLimit: Infinity };
    const st = Date.now();
    const best = solveCube(fs1, counter);
    const ms = Date.now() - st;
    assert(best, 'solve returned a solution');
    assert(applyFaceletMoves(fs1, best.moves) === SOLVED, 'solution verifies, cube ' + i);
    totalLen += best.len; worst = Math.max(worst, best.len);
    totalMs += ms; totalNodes += counter.nodes;
    console.log('cube ' + i + ' scramble=' + len + ' solved=' + best.len + ' moves, ' + ms + 'ms, ' + counter.nodes + ' nodes');
  }
  console.log('solve ok: mean len ' + (totalLen / 10).toFixed(1) + ' worst ' + worst +
    ' mean ' + (totalMs / 10).toFixed(0) + 'ms/cube mean nodes ' + Math.round(totalNodes / 10));
  // Determinism: same cube twice -> identical bytes.
  const scr = randomScramble(rng, 18);
  const fs1 = applyFaceletMoves(SOLVED, scr);
  const c1 = { nodes: 0, limit: PER_CUBE_BUDGET, hitAxis: false, callLimit: Infinity };
  const c2 = { nodes: 0, limit: PER_CUBE_BUDGET, hitAxis: false, callLimit: Infinity };
  const b1 = solveCube(fs1, c1), b2 = solveCube(fs1, c2);
  assert(movesToString(b1.moves) === movesToString(b2.moves), 'determinism');
  console.log('determinism ok');
  console.log('ALL SELF-TESTS PASSED');
}

main();
