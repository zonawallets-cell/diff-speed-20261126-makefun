// solve.js — a faster drop-in for makefun-diff 1.0.0 (diff-speed-01-run-20261126).
//
// Technique: intern every line to a small integer id (one Map per case), then run
// Myers's greedy search on typed Int32Array V-arrays over those ids, with the
// house rule followed exactly: common prefix then common suffix trimmed first;
// from the first lines, on each diagonal the path reaching furthest into the old
// text wins, a deletion wins over an insertion when both reach the same point,
// no move past either text's end, no edge-diagonal pruning, every run of equal
// lines followed as far as it goes, and the first path to reach both ends is the
// script. The V-array of every depth is kept so the backtrack replays the same
// choices the forward search made, giving the identical edit script. The patch
// is then formatted by the same rule as makefun-diff: hunks with up to 3 kept
// lines of context, runs at most 6 kept lines apart sharing a hunk, deletions
// before insertions in each run, "%" after a line with no trailing newline.
//
// Speed notes: lines are interned from the split parts directly (no per-line
// string built); only the last line of a text may lack "\n", so it is the only
// one whose key is marked (its part plus "\n", which no line with "\n" can
// collide with, since a split part never contains "\n"). The id arrays carry a
// sentinel past their end (-1 in the old array, -2 in the new one, never equal
// to a real id and never equal to each other), so the snake loop is a bare
// integer comparison with no bounds checks. No object is allocated per diagonal
// step; the only per-depth allocation is the next V-array itself. The forward
// loop handles the two edge diagonals separately, so the interior loop reads
// its two predecessors unguarded, and termination is checked only on the one
// diagonal that can reach both ends (k = N - M).

/** Op kinds, as small ints for the backtracked op list. */
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/**
 * The edit script of the middle slices A into B as [kind, count] runs, in
 * order, by the house rule. A and B are Int32Arrays of interned line ids with
 * a sentinel past the end (A[N] = -1, B[M] = -2); N and M are their true
 * lengths. Returns [] when both are empty.
 */
function myersRuns(A, B, N, M) {
  if (N === 0 && M === 0) return [];
  // Vs[d] is the V-array after d edits: Vs[d][k + d] is the old lines consumed
  // (0..N) on diagonal k after following its snake, or -1 when no path of d
  // edits reaches that diagonal.
  const Vs = [];
  const kStar = N - M;
  let cur = new Int32Array(1);
  let x = 0;
  while (A[x] === B[x]) x++; // diagonal 0: y = x; the sentinels stop the walk
  cur[0] = x;
  Vs.push(cur);
  let D = x === N && x === M ? 0 : -1;
  for (let d = 1; D < 0 && d <= N + M; d++) {
    const prev = Vs[d - 1];
    cur = new Int32Array(2 * d + 1);
    cur.fill(-1);
    const lastJ = 2 * d - 2;
    // j = 0 (k = -d): only an insertion can reach this diagonal.
    {
      const insX = prev[0];
      if (insX >= 0 && insX + d <= M) {
        let nx = insX;
        let y = nx + d;
        while (A[nx] === B[y]) { nx++; y++; }
        cur[0] = nx;
      }
    }
    // Interior diagonals: both predecessors exist in prev.
    for (let j = 2, k = 2 - d; j <= lastJ; j += 2, k += 2) {
      const delX = prev[j - 2];
      const insX = prev[j];
      const canDel = delX >= 0 && delX < N;
      const canIns = insX >= 0 && insX - k <= M;
      let nx;
      if (canDel && (!canIns || delX + 1 >= insX)) nx = delX + 1;
      else if (canIns) nx = insX;
      else continue; // cur[j] stays -1: no path reaches this diagonal
      let y = nx - k;
      while (A[nx] === B[y]) { nx++; y++; }
      cur[j] = nx;
    }
    // j = 2d (k = d): only a deletion can reach this diagonal.
    {
      const delX = prev[lastJ];
      if (delX >= 0 && delX < N) {
        let nx = delX + 1;
        let y = nx - d;
        while (A[nx] === B[y]) { nx++; y++; }
        cur[2 * d] = nx;
      }
    }
    // Termination: only diagonal kStar can reach both ends.
    const jStar = kStar + d;
    if (jStar >= 0 && jStar <= 2 * d && (jStar & 1) === 0 && cur[jStar] === N) D = d;
    Vs.push(cur);
  }
  if (D < 0) throw new Error('makefun-diff: the search ended without reaching both ends');

  // Backtrack from (D, kStar, N): replay each depth's choice from Vs[d - 1]
  // (the same comparison the forward search made), walk the snake back, then
  // the one edit step. Ops are collected in reverse, one per line.
  const rev = [];
  let d = D;
  let k = kStar;
  x = N;
  while (d > 0) {
    const prev = Vs[d - 1];
    const dm1 = d - 1;
    const delX = k - 1 >= -dm1 && k - 1 <= dm1 ? prev[k - 1 + dm1] : -1;
    const insX = k + 1 >= -dm1 && k + 1 <= dm1 ? prev[k + 1 + dm1] : -1;
    const canDel = delX >= 0 && delX < N;
    const canIns = insX >= 0 && insX - k <= M;
    let xCand;
    let wasDel;
    if (canDel && (!canIns || delX + 1 >= insX)) { xCand = delX + 1; wasDel = true; }
    else { xCand = insX; wasDel = false; }
    while (x > xCand) { rev.push(KEEP); x--; }
    if (wasDel) { rev.push(DELETE); x = delX; k--; }
    else { rev.push(INSERT); k++; }
    d--;
  }
  while (x > 0) { rev.push(KEEP); x--; }

  const runs = [];
  for (let i = rev.length - 1; i >= 0; i--) {
    const kind = rev[i];
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] === kind) last[1]++;
    else runs.push([kind, 1]);
  }
  return runs;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, part, hasNl) {
  return hasNl ? op + part + '\n' : op + part + '\n%\n';
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  // Split only: parts[i] is line i without its "\n"; a trailing "" part is
  // not a line. Only the last line of a text may lack "\n".
  const pA = input.old.split('\n');
  const pB = input.new.split('\n');
  const n = pA[pA.length - 1] === '' ? pA.length - 1 : pA.length;
  const m = pB[pB.length - 1] === '' ? pB.length - 1 : pB.length;
  const aEndsNl = pA.length - 1 === n;
  const bEndsNl = pB.length - 1 === m;

  // Intern the lines of both texts to integer ids, one Map per case. Every
  // line but the last of a text ends with "\n", so its part is its key; the
  // last line's key is its part plus "\n" when it has none, which no line
  // with "\n" can collide with (a split part never contains "\n").
  const ids = new Map();
  let nextId = 0;
  const aIds = new Int32Array(n + 1);
  for (let i = 0; i < n - 1; i++) {
    const s = pA[i];
    let id = ids.get(s);
    if (id === undefined) { id = nextId++; ids.set(s, id); }
    aIds[i] = id;
  }
  if (n > 0) {
    const s = aEndsNl ? pA[n - 1] : pA[n - 1] + '\n';
    let id = ids.get(s);
    if (id === undefined) { id = nextId++; ids.set(s, id); }
    aIds[n - 1] = id;
  }
  aIds[n] = -1;
  const bIds = new Int32Array(m + 1);
  for (let i = 0; i < m - 1; i++) {
    const s = pB[i];
    let id = ids.get(s);
    if (id === undefined) { id = nextId++; ids.set(s, id); }
    bIds[i] = id;
  }
  if (m > 0) {
    const s = bEndsNl ? pB[m - 1] : pB[m - 1] + '\n';
    let id = ids.get(s);
    if (id === undefined) { id = nextId++; ids.set(s, id); }
    bIds[m - 1] = id;
  }
  bIds[m] = -2;

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && aIds[prefix] === bIds[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && aIds[n - 1 - suffix] === bIds[m - 1 - suffix]) suffix++;

  // The middle slices, copied with their sentinels past the end.
  const N = n - suffix - prefix;
  const M = m - suffix - prefix;
  const A = new Int32Array(N + 1);
  A.set(aIds.subarray(prefix, n - suffix));
  A[N] = -1;
  const B = new Int32Array(M + 1);
  B.set(bIds.subarray(prefix, m - suffix));
  B[M] = -2;

  const runs = [];
  if (prefix > 0) runs.push([KEEP, prefix]);
  for (const r of myersRuns(A, B, N, M)) runs.push(r);
  if (suffix > 0) runs.push([KEEP, suffix]);

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    const kind = r[0];
    const count = r[1];
    if (kind === KEEP) {
      o += count;
      p += count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (kind === DELETE) {
      c.dels += count;
      o += count;
      deleted += count;
    } else {
      c.ins += count;
      p += count;
      inserted += count;
    }
  }

  // The hunks: change runs at most 2 * 3 kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 6) h.push(c);
    else hunks.push([c]);
  }
  const out = ['makefun-diff/1 old=' + n + ' new=' + m + ' hunks=' + hunks.length + ' deleted=' + deleted + ' inserted=' + inserted + '\n'];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - 3);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(3, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push('@ ' + (oldStart + 1) + ' ' + (oldEnd - oldStart) + ' ' + (newStart + 1) + ' ' + (newEnd - newStart) + '\n');
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', pA[at], at < n - 1 || aEndsNl));
      for (let i = 0; i < c.dels; i++) out.push(written('-', pA[c.o + i], c.o + i < n - 1 || aEndsNl));
      for (let i = 0; i < c.ins; i++) out.push(written('+', pB[c.p + i], c.p + i < m - 1 || bEndsNl));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', pA[at], at < n - 1 || aEndsNl));
  }
  return out.join('');
}
