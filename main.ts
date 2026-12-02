// Nonogram solver — make.fun nonogram-solver-01-run-20261202
// One program answers 10 instances in a single run.
// Reads /input/<id>/puzzle.txt for i001..i010, writes /output/<id>/solution.txt.
//
// Method: exact line solving by forward/backward dynamic programming,
// iterated to a fixpoint, then probing (each unknown cell tried both
// ways; contradictions force values, and cells decided identically in
// both trials are forced), then deterministic depth-first search that
// branches on whole-line placements of the most constrained line.
// Work is budgeted by a fixed work count, never by the clock, so two
// runs write identical bytes. Node 22, standard library only, no
// dependencies.

const fs = require('node:fs');
const path = require('node:path');

// The grader mounts the instance at /input and /output. Under its docker
// sandbox those are real paths; under its local process driver they arrive
// as MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR instead. Command-line paths
// (used for local testing) take priority.
const INPUT_DIR = process.argv[2] || process.env.MAKEFUN_INPUT_DIR || '/input';
const OUTPUT_DIR = process.argv[3] || process.env.MAKEFUN_OUTPUT_DIR || '/output';
const IDS = ['i001', 'i002', 'i003', 'i004', 'i005', 'i006', 'i007', 'i008', 'i009', 'i010'];

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// Deterministic work budget. Every line DP costs n*(k+1) work units,
// counted in WORK (module level: one set per process). The cap is on
// work, never on the clock, so two runs write identical bytes. The cap
// is PER PUZZLE (base/cap reset in solvePuzzle) so one hard puzzle
// cannot starve the rest of the set; propagate stops early (soundly,
// returning a partial state) once the puzzle's cap is hit.
const WORK = { n: 0, base: 0, cap: 500000000 };
function outOfWork() { return WORK.n - WORK.base >= WORK.cap; }
// Debug counters (stderr only, NG_DEBUG=1): probe rounds, probe cells
// that made progress, total probe cells tried.
const DBG = { rounds: 0, progress: 0, cells: 0 };

// ---------- parsing ----------

function parseClue(text) {
  const t = (text || '').trim();
  if (t === '' || t === '0') return [];
  return t.split(/\s+/).map(Number);
}

function parsePuzzle(text) {
  const lines = text.split('\n');
  const first = lines[0].trim().split(/\s+/).map(Number);
  const w = first[0];
  const h = first[1];
  const rows = [];
  const cols = [];
  for (let r = 0; r < h; r++) rows.push(parseClue(lines[1 + r]));
  for (let c = 0; c < w; c++) cols.push(parseClue(lines[1 + h + c]));
  return { w, h, rows, cols };
}

// ---------- line solver (forward/backward DP) ----------

function makeScratch(maxN, maxK) {
  const stride = maxK + 1;
  return {
    stride,
    pref: new Uint8Array((maxN + 1) * stride),
    suff: new Uint8Array((maxN + 1) * stride),
    cntPref: new Float64Array((maxN + 1) * stride),
    cntSuff: new Float64Array((maxN + 1) * stride),
    emptyPref: new Int32Array(maxN + 1),
    diff: new Int32Array(maxN + 1),
    fdiff: new Float64Array(maxN + 1),
    line: new Uint8Array(maxN),
    canFill: new Uint8Array(maxN),
    canEmpty: new Uint8Array(maxN),
    changed: new Int32Array(maxN),
    changedCount: 0,
    // Belief-propagation scratch: per-cell weights and marginals.
    bpWf: new Float64Array(maxN),
    bpWe: new Float64Array(maxN),
    bpMarg: new Float64Array(maxN),
  };
}

// Solve one line in place. st is the line's cell states (length n),
// cl is its clue (array of block lengths). Returns -1 on contradiction,
// 0 when nothing changed, 1 when cells were decided. Decided cells are
// listed in S.changed (S.changedCount of them).
function lineSolve(st, cl, S) {
  const n = st.length;
  const k = cl.length;
  const stride = S.stride;
  const pref = S.pref;
  const suff = S.suff;
  const emptyPref = S.emptyPref;
  emptyPref[0] = 0;
  for (let i = 0; i < n; i++) emptyPref[i + 1] = emptyPref[i] + (st[i] === EMPTY ? 1 : 0);

  // pref[i][j]: first j blocks fit in the first i cells.
  pref[0] = 1;
  for (let j = 1; j <= k; j++) pref[j] = 0;
  for (let i = 1; i <= n; i++) {
    pref[i * stride] = (pref[(i - 1) * stride] && st[i - 1] !== FILLED) ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      let v = 0;
      if (st[i - 1] !== FILLED) v = pref[(i - 1) * stride + j];
      const c = cl[j - 1];
      if (i >= c && emptyPref[i] - emptyPref[i - c] === 0) {
        if (i - c === 0) { if (pref[j - 1]) v = 1; }
        else if (st[i - c - 1] !== FILLED && pref[(i - c - 1) * stride + (j - 1)]) v = 1;
      }
      pref[i * stride + j] = v;
    }
  }

  // suff[i][j]: blocks j..k-1 fit in cells [i, n).
  suff[n * stride + k] = 1;
  for (let j = 0; j < k; j++) suff[n * stride + j] = 0;
  for (let i = n - 1; i >= 0; i--) {
    suff[i * stride + k] = (suff[(i + 1) * stride + k] && st[i] !== FILLED) ? 1 : 0;
    for (let j = k - 1; j >= 0; j--) {
      let v = 0;
      if (st[i] !== FILLED) v = suff[(i + 1) * stride + j];
      const c = cl[j];
      if (i + c <= n && emptyPref[i + c] - emptyPref[i] === 0) {
        if (i + c === n) { if (j + 1 === k) v = 1; }
        else if (st[i + c] !== FILLED && suff[(i + c + 1) * stride + (j + 1)]) v = 1;
      }
      suff[i * stride + j] = v;
    }
  }

  if (!pref[n * stride + k]) return -1;

  // Per-cell possibilities.
  const canFill = S.canFill;
  const canEmpty = S.canEmpty;
  const diff = S.diff;
  for (let p = 0; p <= n; p++) diff[p] = 0;
  for (let p = 0; p < n; p++) { canFill[p] = 0; canEmpty[p] = 0; }
  for (let p = 0; p < n; p++) {
    if (st[p] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if (pref[p * stride + j] && suff[(p + 1) * stride + j]) { canEmpty[p] = 1; break; }
    }
  }
  for (let b = 0; b < k; b++) {
    const c = cl[b];
    for (let s = 0; s + c <= n; s++) {
      if (emptyPref[s + c] - emptyPref[s] > 0) continue;
      if (s > 0 && st[s - 1] === FILLED) continue;
      if (s + c < n && st[s + c] === FILLED) continue;
      const before = s === 0 ? pref[b] : pref[(s - 1) * stride + b];
      if (!before) continue;
      const afterIdx = s + c >= n ? n : s + c + 1;
      if (!suff[afterIdx * stride + (b + 1)]) continue;
      diff[s]++;
      diff[s + c]--;
    }
  }
  let acc = 0;
  for (let p = 0; p < n; p++) { acc += diff[p]; canFill[p] = acc > 0 ? 1 : 0; }

  let changed = 0;
  for (let p = 0; p < n; p++) {
    if (st[p] !== UNKNOWN) continue;
    if (!canFill[p] && !canEmpty[p]) return -1;
    if (!canFill[p]) { st[p] = EMPTY; S.changed[changed++] = p; }
    else if (!canEmpty[p]) { st[p] = FILLED; S.changed[changed++] = p; }
  }
  S.changedCount = changed;
  return changed > 0 ? 1 : 0;
}

// Count the valid placements of a line, forward and backward (exact;
// counts fit in a double for the sizes here). Fills S.cntPref and
// S.cntSuff; returns the total. Used to pick how to branch.
function countLine(st, cl, S) {
  const n = st.length;
  const k = cl.length;
  WORK.n += n * (k + 1);
  const stride = S.stride;
  const cp = S.cntPref;
  const cs = S.cntSuff;
  const ep = S.emptyPref;
  ep[0] = 0;
  for (let i = 0; i < n; i++) ep[i + 1] = ep[i] + (st[i] === EMPTY ? 1 : 0);
  cp[0] = 1;
  for (let j = 1; j <= k; j++) cp[j] = 0;
  for (let i = 1; i <= n; i++) {
    cp[i * stride] = (cp[(i - 1) * stride] && st[i - 1] !== FILLED) ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      let v = 0;
      if (st[i - 1] !== FILLED) v = cp[(i - 1) * stride + j];
      const c = cl[j - 1];
      if (i >= c && ep[i] - ep[i - c] === 0) {
        if (i - c === 0) v += cp[j - 1];
        else if (st[i - c - 1] !== FILLED) v += cp[(i - c - 1) * stride + (j - 1)];
      }
      cp[i * stride + j] = v;
    }
  }
  cs[n * stride + k] = 1;
  for (let j = 0; j < k; j++) cs[n * stride + j] = 0;
  for (let i = n - 1; i >= 0; i--) {
    cs[i * stride + k] = (cs[(i + 1) * stride + k] && st[i] !== FILLED) ? 1 : 0;
    for (let j = k - 1; j >= 0; j--) {
      let v = 0;
      if (st[i] !== FILLED) v = cs[(i + 1) * stride + j];
      const c = cl[j];
      if (i + c <= n && ep[i + c] - ep[i] === 0) {
        if (i + c === n) { if (j + 1 === k) v = 1; }
        else if (st[i + c] !== FILLED) v += cs[(i + c + 1) * stride + (j + 1)];
      }
      cs[i * stride + j] = v;
    }
  }
  return cp[n * stride + k];
}

// For each cell of a line, how many of its valid placements fill it.
// Call after countLine. The share filled/total is the cell's fill
// fraction: the branching heuristic below splits on the cell nearest 0.5.
function fillCounts(st, cl, S) {
  const n = st.length;
  const k = cl.length;
  WORK.n += n * (k + 1);
  const stride = S.stride;
  const cp = S.cntPref;
  const cs = S.cntSuff;
  const ep = S.emptyPref;
  const out = new Float64Array(n);
  const fdiff = S.fdiff;
  for (let p = 0; p <= n; p++) fdiff[p] = 0;
  for (let b = 0; b < k; b++) {
    const c = cl[b];
    for (let s = 0; s + c <= n; s++) {
      if (ep[s + c] - ep[s] > 0) continue;
      if (s > 0 && st[s - 1] === FILLED) continue;
      if (s + c < n && st[s + c] === FILLED) continue;
      const before = s === 0 ? cp[b] : cp[(s - 1) * stride + b];
      if (!before) continue;
      const afterIdx = s + c >= n ? n : s + c + 1;
      const after = cs[afterIdx * stride + (b + 1)];
      if (!after) continue;
      const ways = before * after;
      fdiff[s] += ways;
      fdiff[s + c] -= ways;
    }
  }
  let acc = 0;
  for (let p = 0; p < n; p++) { acc += fdiff[p]; out[p] = acc; }
  return out;
}

// ---------- belief propagation (weighted line marginals) ----------
// Per-cell marginal P(filled) of one line under a weighted distribution:
// each cell contributes wf (if filled) or we (if empty) to a placement's
// weight. The block weight is the product of wf over the block's span,
// computed directly (never a ratio of prefix products: a zero weight
// before the span would make the ratio 0/0). Returns a Float64Array of
// marginals, or null when the total weight is 0 (no placement fits the
// weights). Used by the loopy belief propagation below. Reuses the
// count scratch (cntPref/cntSuff) as its forward/backward tables.
function lineMarginalsBP(st, cl, wf, we, S) {
  const n = st.length;
  const k = cl.length;
  const stride = S.stride;
  const F = S.cntPref;
  const B = S.cntSuff;
  const ep = S.emptyPref;
  const marg = S.bpMarg;
  ep[0] = 0;
  for (let i = 0; i < n; i++) ep[i + 1] = ep[i] + (st[i] === EMPTY ? 1 : 0);
  function spanProd(a, b) { let p = 1; for (let t = a; t < b; t++) p *= wf[t]; return p; }
  F[0] = 1;
  for (let j = 1; j <= k; j++) F[j] = 0;
  for (let i = 1; i <= n; i++) {
    F[i * stride] = (st[i - 1] !== FILLED) ? F[(i - 1) * stride] * we[i - 1] : 0;
    for (let j = 1; j <= k; j++) {
      let v = 0;
      if (st[i - 1] !== FILLED) v = F[(i - 1) * stride + j] * we[i - 1];
      const c = cl[j - 1];
      if (i >= c && ep[i] - ep[i - c] === 0) {
        let ways = 0;
        if (i - c === 0) ways = F[j - 1];
        else if (st[i - c - 1] !== FILLED) ways = F[(i - c - 1) * stride + (j - 1)] * we[i - c - 1];
        if (ways > 0) v += ways * spanProd(i - c, i);
      }
      F[i * stride + j] = v;
    }
  }
  const total = F[n * stride + k];
  if (!(total > 0) || !isFinite(total)) return null;
  B[n * stride + k] = 1;
  for (let j = 0; j < k; j++) B[n * stride + j] = 0;
  for (let i = n - 1; i >= 0; i--) {
    B[i * stride + k] = (st[i] !== FILLED) ? B[(i + 1) * stride + k] * we[i] : 0;
    for (let j = k - 1; j >= 0; j--) {
      let v = 0;
      if (st[i] !== FILLED) v = B[(i + 1) * stride + j] * we[i];
      const c = cl[j];
      if (i + c <= n && ep[i + c] - ep[i] === 0) {
        if (i + c === n) { if (j + 1 === k) v += spanProd(i, n); }
        else if (st[i + c] !== FILLED) v += B[(i + c + 1) * stride + (j + 1)] * we[i + c] * spanProd(i, i + c);
      }
      B[i * stride + j] = v;
    }
  }
  for (let s = 0; s < n; s++) marg[s] = 0;
  for (let b = 0; b < k; b++) {
    const c = cl[b];
    for (let s = 0; s + c <= n; s++) {
      if (ep[s + c] - ep[s] > 0) continue;
      if (s > 0 && st[s - 1] === FILLED) continue;
      if (s + c < n && st[s + c] === FILLED) continue;
      const bef = s === 0 ? F[b] : F[(s - 1) * stride + b] * we[s - 1];
      if (!bef) continue;
      const aftIdx = s + c >= n ? n : s + c + 1;
      const aft = B[aftIdx * stride + (b + 1)];
      if (!aft) continue;
      const sep = s + c < n ? we[s + c] : 1;
      const ways = bef * spanProd(s, s + c) * sep * aft;
      if (ways > 0) { marg[s] += ways; marg[s + c] -= ways; }
    }
  }
  let acc = 0;
  for (let s = 0; s < n; s++) { acc += marg[s]; marg[s] = acc / total; }
  return marg;
}

// List every valid placement of a line as a full cell pattern
// (FILLED/EMPTY per cell), up to cap placements. Only called on the
// most constrained line, so the list stays short.
function enumeratePlacements(st, cl, cap) {
  const n = st.length;
  const k = cl.length;
  const out = [];
  const cur = new Uint8Array(n);
  function rec(b, pos) {
    if (out.length >= cap) return;
    if (b === k) {
      for (let t = pos; t < n; t++) if (st[t] === FILLED) return;
      for (let t = pos; t < n; t++) cur[t] = EMPTY;
      out.push(cur.slice());
      return;
    }
    const c = cl[b];
    for (let s = pos; s + c <= n; s++) {
      let ok = true;
      for (let t = pos; t < s; t++) if (st[t] === FILLED) { ok = false; break; }
      if (!ok) break;
      for (let t = s; t < s + c; t++) if (st[t] === EMPTY) { ok = false; break; }
      if (!ok) continue;
      if (s + c < n && st[s + c] === FILLED) continue;
      for (let t = pos; t < s; t++) cur[t] = EMPTY;
      for (let t = s; t < s + c; t++) cur[t] = FILLED;
      if (s + c < n) cur[s + c] = EMPTY;
      rec(b + 1, s + c + 1);
      if (out.length >= cap) return;
    }
  }
  rec(0, 0);
  WORK.n += out.length * n;
  return out;
}

// ---------- puzzle solving: propagation + search ----------

function solvePuzzle(puzzle, globalBudget, bpBudget) {
  const { w, h, rows, cols } = puzzle;
  const totalLines = h + w;
  let maxK = 0;
  for (const cl of rows) maxK = Math.max(maxK, cl.length);
  for (const cl of cols) maxK = Math.max(maxK, cl.length);
  const S = makeScratch(Math.max(w, h), maxK);
  const grid = new Uint8Array(w * h);

  const queue = [];
  const inQueue = new Uint8Array(totalLines);
  let qHead = 0;
  function enqueue(id) {
    if (!inQueue[id]) { inQueue[id] = 1; queue.push(id); }
  }

  function lineLength(id) { return id < h ? w : h; }
  function lineClues(id) { return id < h ? rows[id] : cols[id - h]; }

  function getLine(g, id) {
    if (id < h) {
      const base = id * w;
      for (let c = 0; c < w; c++) S.line[c] = g[base + c];
      return w;
    }
    const c = id - h;
    for (let r = 0; r < h; r++) S.line[r] = g[r * w + c];
    return h;
  }

  function putLine(g, id) {
    if (id < h) {
      const base = id * w;
      for (let i = 0; i < S.changedCount; i++) {
        const p = S.changed[i];
        g[base + p] = S.line[p];
      }
    } else {
      const c = id - h;
      for (let i = 0; i < S.changedCount; i++) {
        const p = S.changed[i];
        g[p * w + c] = S.line[p];
      }
    }
  }

  function applyPlacement(g, id, pl) {
    if (id < h) {
      const base = id * w;
      for (let p = 0; p < pl.length; p++) g[base + p] = pl[p];
    } else {
      const c = id - h;
      for (let p = 0; p < pl.length; p++) g[p * w + c] = pl[p];
    }
  }

  function isSolved(g) {
    for (let i = 0; i < g.length; i++) if (g[i] === UNKNOWN) return false;
    return true;
  }

  // Propagate one line at a time from a work queue. seeds lists the lines
  // to start from (null = all lines, used at the root); a changed cell
  // enqueues the perpendicular line crossing it. Returns false on
  // contradiction (some line has no valid placement). When noWorkCap is
  // set, the per-puzzle work cap is not consulted: belief-propagation
  // decimation is already bounded by its node budget, and a partial
  // propagation there would break the search.
  function propagate(g, seeds, noWorkCap) {
    queue.length = 0;
    qHead = 0;
    inQueue.fill(0);
    if (seeds) {
      for (const id of seeds) enqueue(id);
    } else {
      for (let i = 0; i < totalLines; i++) enqueue(i);
    }
    while (qHead < queue.length) {
      if (!noWorkCap && outOfWork()) return true;
      const id = queue[qHead++];
      inQueue[id] = 0;
      const n = getLine(g, id);
      WORK.n += n * (lineClues(id).length + 1);
      const res = lineSolve(S.line.subarray(0, n), lineClues(id), S);
      if (res < 0) return false;
      if (res > 0) {
        for (let i = 0; i < S.changedCount; i++) {
          const p = S.changed[i];
          if (id < h) enqueue(h + p);
          else enqueue(p);
        }
        putLine(g, id);
      }
    }
    return true;
  }

  // ---------- probing (stronger than line solving alone) ----------
  // A probe tries one unknown cell both ways. A trial that contradicts
  // forces the other value; cells decided identically in both trials
  // are forced in every solution. All sound: the current grid is
  // extendable to a solution (the planted one), so a contradiction
  // under an assumption refutes that assumption. Trials run on copies,
  // seeded from the two lines crossing the probe cell.

  function trial(g, id, p, val) {
    const g2 = g.slice();
    setCell(g2, id, p, val);
    const seeds = id < h ? [id, h + p] : [p, id];
    const ok = propagate(g2, seeds);
    if (!ok) return { ok: false };
    if (isSolved(g2)) return { ok: true, solved: g2, grid: g2 };
    const decided = [];
    for (let i = 0; i < g.length; i++) {
      if (g[i] === UNKNOWN && g2[i] !== UNKNOWN) decided.push([i, g2[i]]);
    }
    return { ok: true, decided, grid: g2 };
  }

  // Probe one cell both ways. Applies forced values to g. Returns
  // 2 = solved (g now holds the solution), 1 = progress, 0 = none.
  // When one trial contradicts, the other trial's whole grid is
  // adopted: its assumption is proven, so every cell it decided is
  // forced (no re-propagation needed).
  function probeCell(g, id, p) {
    const a = trial(g, id, p, FILLED);
    if (a.ok && a.solved) { g.set(a.solved); return 2; }
    const b = trial(g, id, p, EMPTY);
    if (b.ok && b.solved) { g.set(b.solved); return 2; }
    if (!a.ok) { g.set(b.grid); return 1; }
    if (!b.ok) { g.set(a.grid); return 1; }
    const inB = new Map();
    for (const [i, v] of b.decided) inB.set(i, v);
    const forced = [];
    for (const [i, v] of a.decided) {
      if (inB.get(i) === v) forced.push([i, v]);
    }
    if (forced.length === 0) return 0;
    const seeds2 = [];
    for (const [i, v] of forced) {
      g[i] = v;
      seeds2.push(Math.floor(i / w), h + (i % w));
    }
    propagate(g, seeds2);
    return 1;
  }

  // Pick probe cells: from the lines with the fewest unknown cells,
  // up to `perLine` cells per line (the unknown cells whose fill
  // fraction is nearest one half — the most informative splits), up to
  // `limit` cells total. Deterministic order.
  function pickProbeCells(g, limit, perLine) {
    const lines = [];
    for (let id = 0; id < totalLines; id++) {
      const n = getLine(g, id);
      let unk = 0;
      for (let p = 0; p < n; p++) if (S.line[p] === UNKNOWN) unk++;
      if (unk > 0) lines.push([unk, id]);
    }
    lines.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cands = [];
    for (const [, id] of lines) {
      if (cands.length >= limit) break;
      const n = getLine(g, id);
      const cl = lineClues(id);
      const cnt = countLine(S.line.subarray(0, n), cl, S);
      if (cnt === 0) continue;
      const fc = fillCounts(S.line.subarray(0, n), cl, S);
      const cells = [];
      for (let p = 0; p < n; p++) {
        if (S.line[p] !== UNKNOWN) continue;
        cells.push([Math.abs(fc[p] / cnt - 0.5), p]);
      }
      cells.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      for (let t = 0; t < Math.min(perLine, cells.length); t++) {
        cands.push([id, cells[t][1]]);
        if (cands.length >= limit) break;
      }
    }
    return cands;
  }

  // Try probe cells in order until one makes progress (or solves).
  // Returns 2 = solved, 1 = progress, 0 = none. Stops the sweep when
  // the round's work budget is spent.
  function tryProbeCells(g, cands, roundWorkStart, roundWorkCap) {
    for (const [id, p] of cands) {
      if (WORK.n - roundWorkStart >= roundWorkCap) return 0;
      if (outOfWork()) return 0;
      DBG.cells++;
      const r = probeCell(g, id, p);
      if (r === 2) return 2;
      if (r === 1) { DBG.progress++; return 1; }
    }
    return 0;
  }

  // Full probing sweep: every unknown cell, in index order, tried both
  // ways; repeat passes until a full pass moves nothing. Far stronger
  // than candidate probing on medium puzzles (it cracks the 40-50
  // tier), but a whole sweep over a 60-70 puzzle costs too much for
  // the one cell it usually decides, so the caller only uses it for
  // puzzles under 2500 cells. Returns 2 = solved, 0 = stall / out of
  // work, -1 = contradiction.
  function probeFull(g) {
    let passes = 0;
    while (passes < 50) {
      if (outOfWork()) return 0;
      if (!propagate(g, null)) return -1;
      if (isSolved(g)) return 2;
      let moved = false;
      for (let i = 0; i < g.length; i++) {
        if (g[i] !== UNKNOWN) continue;
        if (outOfWork()) return 0;
        const id = Math.floor(i / w);
        const p = i % w;
        DBG.cells++;
        const r = probeCell(g, id, p);
        if (r === 2) return 2;
        if (r === 1) { DBG.progress++; moved = true; }
      }
      if (!moved) return 0;
      DBG.rounds++;
      passes++;
    }
    return 0;
  }

  // Probe rounds at the root until no candidate yields progress, the
  // puzzle is solved, or the work cap is hit. Each round first tries
  // the best cell of the 8 most-constrained lines, then — only when
  // that stalls — a wide sweep over the unknown cells of the most
  // constrained lines. Returns 2 = solved, 0 = stall / out of work,
  // -1 = contradiction.
  function probeRoot(g) {
    let rounds = 0;
    while (rounds < 300) {
      if (outOfWork()) return 0;
      if (!propagate(g, null)) return -1;
      if (isSolved(g)) return 2;
      const roundStart = WORK.n;
      const roundCap = 20000000;
      let r = tryProbeCells(g, pickProbeCells(g, 8, 1), roundStart, roundCap);
      if (r === 2) return 2;
      if (r === 0) r = tryProbeCells(g, pickProbeCells(g, 300, Infinity), roundStart, roundCap);
      if (r === 2) return 2;
      if (r === 0) return 0;
      DBG.rounds++;
      rounds++;
    }
    return 0;
  }

  function setCell(g, id, p, val) {
    if (id < h) g[id * w + p] = val;
    else g[p * w + (id - h)] = val;
  }

  // Depth-first search. Branches on the line with the fewest unknown
  // cells: whole-line placements when that line has few of them, else a
  // single cell. Budget counts nodes, never time.
  function search(g, budget, seeds, depth) {
    if (!propagate(g, seeds)) return null;
    if (isSolved(g)) return g;
    if (budget.n <= 0) return null;
    if (depth === 0) {
      // Medium puzzles (under 2500 cells) get the full probing sweep:
      // it decides nearly the whole grid there. Large puzzles keep the
      // cheap candidate probing: a full sweep costs too much for the
      // one cell it usually decides at 60-70 a side.
      const pr = cells < 2500 ? probeFull(g) : probeRoot(g);
      if (pr === 2) return g;
      if (pr < 0) return null;
      if (isSolved(g)) return g;
    }
    budget.n--;
    // Branch on the most constrained line, measured by placement count:
    // take the 5 lines with the fewest unknowns, count each one's
    // placements, pick the smallest count. Whole-line placements are
    // far stronger than single-cell guesses when the count is small.
    const candLines = [];
    for (let id = 0; id < totalLines; id++) {
      const n = getLine(g, id);
      let unk = 0;
      for (let p = 0; p < n; p++) if (S.line[p] === UNKNOWN) unk++;
      if (unk > 0) candLines.push([unk, id]);
    }
    if (candLines.length === 0) return null;
    candLines.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    let bestId = -1;
    let bestCnt = Infinity;
    for (const [, id] of candLines.slice(0, 5)) {
      const n = getLine(g, id);
      const cl = lineClues(id);
      const cnt = countLine(S.line.subarray(0, n), cl, S);
      if (cnt === 0) return null;
      if (cnt < bestCnt) { bestCnt = cnt; bestId = id; }
    }
    if (bestId < 0) return null;
    const n = getLine(g, bestId);
    const cl = lineClues(bestId);
    const cnt = bestCnt;
    if (cnt <= 128) {
      const placements = enumeratePlacements(S.line.subarray(0, n), cl, 256);
      if (placements.length === 0) return null;
      // Only the perpendiculars crossing cells this placement newly
      // sets can change next (the rest of the line was already set).
      const perp = [];
      for (let p = 0; p < n; p++) {
        if (S.line[p] === UNKNOWN) perp.push(bestId < h ? h + p : p);
      }
      for (const pl of placements) {
        const g2 = g.slice();
        applyPlacement(g2, bestId, pl);
        const r = search(g2, budget, perp, depth + 1);
        if (r) return r;
        if (budget.n <= 0) return null;
      }
      return null;
    }
    // Wide-open line: branch on its unknown cell whose fill fraction is
    // farthest from one half (most likely value first) — following the
    // likeliest path finds the planted grid fastest. Only that line and
    // the line crossing the cell can change next.
    const fc = fillCounts(S.line.subarray(0, n), cl, S);
    let p0 = -1;
    let bestScore = -1;
    let bestFrac = 0;
    for (let p = 0; p < n; p++) {
      if (S.line[p] !== UNKNOWN) continue;
      const frac = fc[p] / cnt;
      const score = Math.abs(frac - 0.5);
      if (score > bestScore) { bestScore = score; p0 = p; bestFrac = frac; }
    }
    if (p0 < 0) return null;
    const seeds2 = bestId < h ? [bestId, h + p0] : [p0, bestId];
    const firstVal = bestFrac >= 0.5 ? FILLED : EMPTY;
    for (const val of [firstVal, 3 - firstVal]) {
      const g2 = g.slice();
      setCell(g2, bestId, p0, val);
      const r = search(g2, budget, seeds2, depth + 1);
      if (r) return r;
      if (budget.n <= 0) return null;
    }
    return null;
  }

  // ---------- belief propagation + decimation ----------
  // Proper loopy belief propagation (sum-product) on the factor graph
  // whose factors are the row/column line constraints. Messages are
  // log-odds; a factor's message to a cell is the line's weighted
  // marginal with the cell's own message divided out (the cavity),
  // so no information is double-counted. Beliefs are the product of
  // the row and column messages. Returns the belief array (P(filled)
  // per cell) or null when a weighted line has no placement.
  function computeBeliefs(g, iters, damp) {
    const N = w * h;
    const sigmoid = (x) => 1 / (1 + Math.exp(-x));
    const logit = (p) => Math.log(p / (1 - p));
    const clampL = (x) => Math.max(-6, Math.min(6, x));
    let lr = new Float64Array(N);
    let lc = new Float64Array(N);
    for (let it = 0; it < iters; it++) {
      const newLr = new Float64Array(N);
      for (let r = 0; r < h; r++) {
        const n = getLine(g, r);
        const st = S.line.subarray(0, n);
        const wf = S.bpWf;
        const we = S.bpWe;
        for (let c = 0; c < n; c++) {
          const i = r * w + c;
          if (st[c] === FILLED) { wf[c] = 1; we[c] = 0; }
          else if (st[c] === EMPTY) { wf[c] = 0; we[c] = 1; }
          else { const m = sigmoid(lc[i]); wf[c] = m; we[c] = 1 - m; }
        }
        const m = lineMarginalsBP(st, rows[r], wf, we, S);
        if (!m) return null;
        for (let c = 0; c < n; c++) {
          const i = r * w + c;
          if (st[c] !== UNKNOWN) { newLr[i] = lr[i]; continue; }
          const p = Math.min(0.9999, Math.max(0.0001, m[c]));
          newLr[i] = clampL(logit(p) - lc[i]);
        }
      }
      for (let i = 0; i < N; i++) lr[i] = (1 - damp) * lr[i] + damp * newLr[i];
      const newLc = new Float64Array(N);
      for (let c = 0; c < w; c++) {
        const n = getLine(g, h + c);
        const st = S.line.subarray(0, n);
        const wf = S.bpWf;
        const we = S.bpWe;
        for (let r = 0; r < n; r++) {
          const i = r * w + c;
          if (st[r] === FILLED) { wf[r] = 1; we[r] = 0; }
          else if (st[r] === EMPTY) { wf[r] = 0; we[r] = 1; }
          else { const m = sigmoid(lr[i]); wf[r] = m; we[r] = 1 - m; }
        }
        const m = lineMarginalsBP(st, cols[c], wf, we, S);
        if (!m) return null;
        for (let r = 0; r < n; r++) {
          const i = r * w + c;
          if (st[r] !== UNKNOWN) { newLc[i] = lc[i]; continue; }
          const p = Math.min(0.9999, Math.max(0.0001, m[r]));
          newLc[i] = clampL(logit(p) - lr[i]);
        }
      }
      for (let i = 0; i < N; i++) lc[i] = (1 - damp) * lc[i] + damp * newLc[i];
    }
    const b = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      if (g[i] === FILLED) b[i] = 1;
      else if (g[i] === EMPTY) b[i] = 0;
      else b[i] = sigmoid(clampL(lr[i] + lc[i]));
    }
    return b;
  }

  // Decimation DFS guided by BP beliefs: branch on the most-confident
  // unknown cell, believed value first, propagating after each
  // decision. Bounded by cap nodes (this config) and bpBudget (the
  // set's shared BP node budget). Deterministic: counts only.
  function bpDecimate(g, iters, damp, cap, bpBudget) {
    const b = computeBeliefs(g, iters, damp);
    if (!b) return null;
    const N = w * h;
    const order = [];
    for (let i = 0; i < N; i++) if (g[i] === UNKNOWN) order.push(i);
    order.sort((a, c) => Math.abs(b[c] - 0.5) - Math.abs(b[a] - 0.5));
    let used = 0;
    function dfs(gg) {
      if (used >= cap || bpBudget.n <= 0) return null;
      used++;
      bpBudget.n--;
      if (isSolved(gg)) return gg;
      let cell = -1;
      for (const i of order) { if (gg[i] === UNKNOWN) { cell = i; break; } }
      if (cell < 0) return null;
      const r = Math.floor(cell / w);
      const c = cell % w;
      const firstVal = b[cell] >= 0.5 ? FILLED : EMPTY;
      for (const val of [firstVal, 3 - firstVal]) {
        const g2 = gg.slice();
        g2[cell] = val;
        if (!propagate(g2, [r, h + c], true)) continue;
        const res = dfs(g2);
        if (res) return res;
        if (used >= cap || bpBudget.n <= 0) return null;
      }
      return null;
    }
    return dfs(g.slice());
  }

  // Verify a full grid against every row and column clue.
  function verifyGrid(g) {
    function cluesOfLine(cells) {
      const cl = [];
      let run = 0;
      for (let i = 0; i < cells.length; i++) {
        if (cells[i] === FILLED) run++;
        else if (run) { cl.push(run); run = 0; }
      }
      if (run) cl.push(run);
      return cl;
    }
    const eq = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
    for (let r = 0; r < h; r++) {
      const row = [];
      for (let c = 0; c < w; c++) row.push(g[r * w + c]);
      if (!eq(cluesOfLine(row), rows[r])) return false;
    }
    for (let c = 0; c < w; c++) {
      const col = [];
      for (let r = 0; r < h; r++) col.push(g[r * w + c]);
      if (!eq(cluesOfLine(col), cols[c])) return false;
    }
    return true;
  }

  // Node budget for this puzzle, scaled by its size, capped by what the
  // whole set still has left. Deterministic: counts only, never the clock.
  // Node cost grows steeply with size (longer lines, more lines per
  // propagation), so large loose instances get far fewer nodes — they
  // fail fast instead of eating the set's 60 seconds. Small instances
  // solve in a node or two; medium ones get enough to solve when they can.
  const cells = w * h;
  const workStart = WORK.n;
  // Per-puzzle work cap: small puzzles need almost nothing, medium and
  // large ones get a bounded share so one hard puzzle cannot starve
  // the rest of the set.
  WORK.base = WORK.n;
  WORK.cap = cells < 1000 ? 5000000 : cells < 2500 ? 80000000 : 70000000;
  const dbgStart = { rounds: DBG.rounds, progress: DBG.progress, cells: DBG.cells };
  // Solve order: (1) propagate to the fixpoint; (2) belief-propagation
  // decimation over the config sequence — it cracks the 60-70 tier the
  // placement search cannot; (3) the placement search as a fallback.
  // Every solved grid is verified against the clues before it is used.
  let solved = null;
  let bpNodes = 0;
  const rootOk = propagate(grid, null);
  if (rootOk && isSolved(grid)) {
    solved = grid;
  } else if (rootOk) {
    // BP decimation config sequence: (iterations, damping). (20, 0.7)
    // solves every practice big puzzle and most fresh ones; (40, 0.5)
    // and (50, 0.3) catch the rest. Per-config node cap 2500: a winning
    // config finishes in under 2000 nodes, a losing one is cut off.
    const BP_CONFIGS = [[20, 0.7], [40, 0.5], [50, 0.3]];
    const BP_CAP = 2500;
    for (const [iters, damp] of BP_CONFIGS) {
      if (bpBudget.n <= 0) break;
      const before = bpBudget.n;
      const sol = bpDecimate(grid, iters, damp, BP_CAP, bpBudget);
      bpNodes += before - bpBudget.n;
      if (sol && verifyGrid(sol)) { solved = sol; break; }
    }
  }
  const perPuzzle = cells < 1000 ? 12000 : cells < 2500 ? 8000 : 800;
  const budget = { n: Math.min(perPuzzle, globalBudget.n) };
  const startBudget = budget.n;
  if (!solved) {
    const s2 = search(grid, budget, null, 0);
    if (s2 && verifyGrid(s2)) solved = s2;
  }
  globalBudget.n -= (startBudget - budget.n);
  const nodesUsed = startBudget - budget.n + bpNodes;

  const finalGrid = solved || grid;
  if (process.env.NG_DEBUG) {
    let unk = 0;
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) unk++;
    console.error('puzzle ' + w + 'x' + h + ' solved=' + !!solved +
      ' nodes=' + nodesUsed + ' work=' + (WORK.n - workStart) +
      ' rootUnknown=' + unk + '/' + grid.length +
      ' probeRounds=' + (DBG.rounds - dbgStart.rounds) +
      ' probeProgress=' + (DBG.progress - dbgStart.progress) +
      ' probeCells=' + (DBG.cells - dbgStart.cells));
  }
  for (let i = 0; i < finalGrid.length; i++) {
    if (finalGrid[i] === UNKNOWN) finalGrid[i] = EMPTY;
  }
  return { grid: finalGrid, solved: !!solved, nodes: nodesUsed };
}

// ---------- driver ----------

function main() {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  // Whole-set node budget: a hard cap on search work, shared by the ten
  // instances. Sized so the set finishes well inside 60 seconds.
  const globalBudget = { n: 40000 };
  // Whole-set BP node budget: caps the belief-propagation decimation
  // across the set, so a few hard puzzles cannot eat the 60 seconds.
  // Sized from measured costs (~1.5 ms/node): 12000 nodes is ~18 s.
  const bpBudget = { n: 12000 };
  for (const id of IDS) {
    const inFile = path.join(INPUT_DIR, id, 'puzzle.txt');
    let text;
    try {
      text = fs.readFileSync(inFile, 'utf8');
    } catch (e) {
      continue;
    }
    const puzzle = parsePuzzle(text);
    const { grid } = solvePuzzle(puzzle, globalBudget, bpBudget);
    const outDir = path.join(OUTPUT_DIR, id);
    fs.mkdirSync(outDir, { recursive: true });
    const lines = [];
    for (let r = 0; r < puzzle.h; r++) {
      let row = '';
      for (let c = 0; c < puzzle.w; c++) {
        row += grid[r * puzzle.w + c] === FILLED ? '#' : '.';
      }
      lines.push(row);
    }
    fs.writeFileSync(path.join(outDir, 'solution.txt'), lines.join('\n') + '\n', 'utf8');
  }
  if (process.env.NG_DEBUG) console.error('work units used: ' + WORK.n + ' (per-puzzle caps)');
}

main();
