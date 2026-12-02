// Nonogram solver — make.fun nonogram-solver-01-run-20261202
// One program answers 10 instances in a single run.
// Reads /input/<id>/puzzle.txt for i001..i010, writes /output/<id>/solution.txt.
//
// Method: exact line solving by forward/backward dynamic programming,
// iterated to a fixpoint, then deterministic depth-first search that
// branches on whole-line placements of the most constrained line.
// Work is budgeted by a fixed node count, never by the clock, so two runs
// write identical bytes. Node 22, standard library only, no dependencies.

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
    line: new Uint8Array(maxN),
    canFill: new Uint8Array(maxN),
    canEmpty: new Uint8Array(maxN),
    changed: new Int32Array(maxN),
    changedCount: 0,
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
      for (let t = s; t < s + c; t++) canFill[t] = 1;
    }
  }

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
  const stride = S.stride;
  const cp = S.cntPref;
  const cs = S.cntSuff;
  const ep = S.emptyPref;
  const out = new Float64Array(n);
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
      for (let t = s; t < s + c; t++) out[t] += ways;
    }
  }
  return out;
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
  return out;
}

// ---------- puzzle solving: propagation + search ----------

function solvePuzzle(puzzle, globalBudget) {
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
  // contradiction (some line has no valid placement).
  function propagate(g, seeds) {
    queue.length = 0;
    qHead = 0;
    inQueue.fill(0);
    if (seeds) {
      for (const id of seeds) enqueue(id);
    } else {
      for (let i = 0; i < totalLines; i++) enqueue(i);
    }
    while (qHead < queue.length) {
      const id = queue[qHead++];
      inQueue[id] = 0;
      const n = getLine(g, id);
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

  function setCell(g, id, p, val) {
    if (id < h) g[id * w + p] = val;
    else g[p * w + (id - h)] = val;
  }

  // Depth-first search. Branches on the line with the fewest unknown
  // cells: whole-line placements when that line has few of them, else a
  // single cell. Budget counts nodes, never time.
  function search(g, budget, seeds) {
    if (!propagate(g, seeds)) return null;
    if (isSolved(g)) return g;
    if (budget.n <= 0) return null;
    budget.n--;
    let bestId = -1;
    let bestUnknown = Infinity;
    for (let id = 0; id < totalLines; id++) {
      const n = getLine(g, id);
      let unk = 0;
      for (let p = 0; p < n; p++) if (S.line[p] === UNKNOWN) unk++;
      if (unk > 0 && unk < bestUnknown) {
        bestUnknown = unk;
        bestId = id;
        if (unk === 1) break;
      }
    }
    if (bestId < 0) return null;
    const n = getLine(g, bestId);
    const cl = lineClues(bestId);
    const cnt = countLine(S.line.subarray(0, n), cl, S);
    if (cnt === 0) return null;
    if (cnt > 1 && cnt <= 32) {
      const placements = enumeratePlacements(S.line.subarray(0, n), cl, 64);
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
        const r = search(g2, budget, perp);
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
      const r = search(g2, budget, seeds2);
      if (r) return r;
      if (budget.n <= 0) return null;
    }
    return null;
  }

  // Node budget for this puzzle, scaled by its size, capped by what the
  // whole set still has left. Deterministic: counts only, never the clock.
  // Node cost grows steeply with size (longer lines, more lines per
  // propagation), so large loose instances get far fewer nodes — they
  // fail fast instead of eating the set's 60 seconds. Small instances
  // solve in a node or two; medium ones get enough to solve when they can.
  const cells = w * h;
  const perPuzzle = cells < 1000 ? 12000 : cells < 2500 ? 5000 : 500;
  const budget = { n: Math.min(perPuzzle, globalBudget.n) };
  const startBudget = budget.n;
  const solved = search(grid, budget, null);
  globalBudget.n -= (startBudget - budget.n);
  const nodesUsed = startBudget - budget.n;

  const finalGrid = solved || grid;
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
  const globalBudget = { n: 25000 };
  for (const id of IDS) {
    const inFile = path.join(INPUT_DIR, id, 'puzzle.txt');
    let text;
    try {
      text = fs.readFileSync(inFile, 'utf8');
    } catch (e) {
      continue;
    }
    const puzzle = parsePuzzle(text);
    const { grid } = solvePuzzle(puzzle, globalBudget);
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
}

main();
