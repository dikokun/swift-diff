// SwiftDiff: a byte-exact, faster drop-in for makefun-diff 1.0.0.
//
// Same contract, different engine room:
//  - lines are interned to integer ids once (one shared Map for both texts),
//    so the Myers search compares ints, never strings;
//  - the search keeps only two flat Int32Array V-rows plus one compact
//    snapshot per edit depth d (diagonals -d..d step 2), no path objects
//    or linked lists are allocated while searching;
//  - the winning path is rebuilt by walking the snapshots backwards with
//    the reference's own choice rule (furthest into the old text wins,
//    deletion on a tie), so the edit script is the reference's script;
//  - the patch is emitted as flat pieces and joined once.

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;
const SENT = -1000000000;

/** Split a text into line parts and intern each line (part + newline flag) to an int id. */
function tokenize(text, intern) {
  const parts = text.split('\n');
  const np = parts.length;
  let count = np - 1;
  if (parts[np - 1] !== '') count = np;
  const ids = new Int32Array(count);
  for (let i = 0; i < count; i++) {
    const part = parts[i];
    let base = intern.get(part);
    if (base === undefined) {
      base = intern.size;
      intern.set(part, base);
    }
    // Lines in slot i < np - 1 end with "\n"; the final line may not.
    ids[i] = i < np - 1 ? base * 2 : base * 2 + 1;
  }
  return { parts, np, count, ids };
}

/**
 * The edit runs of the middle slices a[aOff .. aOff+n) and b[bOff .. bOff+m),
 * as [{kind, count}] in order, with the reference search's exact choices.
 * Positions follow the reference: oldPos is the last old line consumed (-1
 * for none) and a diagonal is k = oldPos - newPos.
 */
function middleRuns(a, aOff, n, b, bOff, m) {
  if (n === 0) return m === 0 ? [] : [{ kind: INSERT, count: m }];
  if (m === 0) return [{ kind: DELETE, count: n }];

  const maxD = n + m;
  const offset = maxD + 1;
  const width = 2 * maxD + 3;
  let prev = new Int32Array(width).fill(SENT);
  let curr = new Int32Array(width).fill(SENT);
  const snaps = [];

  // d = 0: the snake from the origin.
  {
    let oldPos = -1;
    let newPos = -1;
    while (oldPos + 1 < n && newPos + 1 < m && a[aOff + oldPos + 1] === b[bOff + newPos + 1]) {
      oldPos++;
      newPos++;
    }
    prev[offset] = oldPos;
    snaps.push(Int32Array.of(oldPos));
    if (oldPos + 1 >= n && newPos + 1 >= m) return oldPos >= 0 ? [{ kind: KEEP, count: oldPos + 1 }] : [];
  }

  let foundD = -1;
  let foundK = 0;
  for (let d = 1; d <= maxD; d++) {
    for (let k = -d; k <= d; k += 2) {
      const delP = k - 1 >= -(d - 1) ? prev[offset + k - 1] : SENT;
      const insP = k + 1 <= d - 1 ? prev[offset + k + 1] : SENT;
      const canDel = delP !== SENT && delP + 1 < n;
      const canIns = insP !== SENT && insP - k < m;
      if (!canDel && !canIns) {
        curr[offset + k] = SENT;
        continue;
      }
      const byDeletion = canDel ? delP + 1 : -2;
      const byInsertion = canIns ? insP : -2;
      let oldPos;
      if (byDeletion >= byInsertion) oldPos = delP + 1;
      else oldPos = insP;
      let newPos = oldPos - k;
      while (oldPos + 1 < n && newPos + 1 < m && a[aOff + oldPos + 1] === b[bOff + newPos + 1]) {
        oldPos++;
        newPos++;
      }
      curr[offset + k] = oldPos;
      if (oldPos + 1 >= n && newPos + 1 >= m) {
        foundD = d;
        foundK = k;
        break;
      }
    }
    const snap = new Int32Array(d + 1);
    for (let j = 0; j <= d; j++) snap[j] = curr[offset - d + 2 * j];
    snaps.push(snap);
    if (foundD >= 0) break;
    const swap = prev;
    prev = curr;
    curr = swap;
  }
  if (foundD < 0) throw new Error('makefun-diff: the search ended without reaching both ends');

  // Walk the snapshots back from (foundD, foundK), collecting the script in
  // reverse: each step contributes its snake (a keep run), then its one edit.
  const revKind = [];
  const revCount = [];
  let k = foundK;
  for (let d = foundD; d >= 1; d--) {
    const oldPosD = snaps[d][(k + d) / 2];
    const prevSnap = snaps[d - 1];
    const delP = k - 1 >= -(d - 1) ? prevSnap[(k - 1 + d - 1) / 2] : SENT;
    const insP = k + 1 <= d - 1 ? prevSnap[(k + 1 + d - 1) / 2] : SENT;
    const canDel = delP !== SENT && delP + 1 < n;
    const canIns = insP !== SENT && insP - k < m;
    const byDeletion = canDel ? delP + 1 : -2;
    const byInsertion = canIns ? insP : -2;
    let moveOldPos;
    let kind;
    if (byDeletion >= byInsertion) {
      moveOldPos = delP + 1;
      kind = DELETE;
      k = k - 1;
    } else {
      moveOldPos = insP;
      kind = INSERT;
      k = k + 1;
    }
    const snake = oldPosD - moveOldPos;
    if (snake > 0) {
      revKind.push(KEEP);
      revCount.push(snake);
    }
    revKind.push(kind);
    revCount.push(1);
  }
  const firstSnake = snaps[0][0] + 1;
  if (firstSnake > 0) {
    revKind.push(KEEP);
    revCount.push(firstSnake);
  }
  // Reverse into forward runs, merging neighbours of the same kind.
  const runs = [];
  for (let i = revKind.length - 1; i >= 0; i--) {
    const kind = revKind[i];
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === kind) last.count += revCount[i];
    else runs.push({ kind, count: revCount[i] });
  }
  return runs;
}

/** makefun-diff 1.0.0's answer for one case's input { old, new }. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const intern = new Map();
  const A = tokenize(input.old, intern);
  const B = tokenize(input.new, intern);
  const n = A.count;
  const m = B.count;
  const a = A.ids;
  const b = B.ids;

  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;

  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  const mid = middleRuns(a, prefix, n - prefix - suffix, b, prefix, m - prefix - suffix);
  for (let i = 0; i < mid.length; i++) runs.push(mid[i]);
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // Change runs: stretches of deletions/insertions between kept lines.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i];
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // Hunks: change runs at most 6 kept lines apart share one; 3 context lines.
  const hunks = [];
  for (let i = 0; i < changes.length; i++) {
    const c = changes[i];
    const h = hunks[hunks.length - 1];
    const prevC = h !== undefined ? h[h.length - 1] : undefined;
    if (prevC !== undefined && c.o - (prevC.o + prevC.dels) <= 6) h.push(c);
    else hunks.push([c]);
  }

  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  const aParts = A.parts;
  const bParts = B.parts;
  const aLast = A.np - 1;
  const bLast = B.np - 1;
  for (let hi = 0; hi < hunks.length; hi++) {
    const h = hunks[hi];
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - 3);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(3, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (let ci = 0; ci < h.length; ci++) {
      const c = h[ci];
      for (; at < c.o; at++) {
        if (at < aLast) out.push('=', aParts[at], '\n');
        else out.push('=', aParts[at], '\n%\n');
      }
      for (let i = 0; i < c.dels; i++) {
        const idx = c.o + i;
        if (idx < aLast) out.push('-', aParts[idx], '\n');
        else out.push('-', aParts[idx], '\n%\n');
      }
      for (let i = 0; i < c.ins; i++) {
        const idx = c.p + i;
        if (idx < bLast) out.push('+', bParts[idx], '\n');
        else out.push('+', bParts[idx], '\n%\n');
      }
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) {
      if (at < aLast) out.push('=', aParts[at], '\n');
      else out.push('=', aParts[at], '\n%\n');
    }
  }
  return out.join('');
}
