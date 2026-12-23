// r0 code: a small unified line diff, so every change can be shown before it is written. No dependency.

/** Unified diff of two texts with 3 lines of context. Very large files fall back to a short summary. */
export function diffLines(a: string, b: string, nameA = 'a', nameB = 'b', context = 3): string {
  const A = a === '' ? [] : a.split('\n'), B = b === '' ? [] : b.split('\n');
  // Trim the common start and end so the table stays small.
  let s = 0; while (s < A.length && s < B.length && A[s] === B[s]) s++;
  let e = 0; while (e < A.length - s && e < B.length - s && A[A.length - 1 - e] === B[B.length - 1 - e]) e++;
  const a2 = A.slice(s, A.length - e), b2 = B.slice(s, B.length - e);
  const head = `--- ${nameA}\n+++ ${nameB}`;
  if (a2.length * b2.length > 4_000_000) return `${head}\n@@ large change: ${a2.length} lines removed, ${b2.length} lines added (too large to show line by line) @@`;
  // Longest common subsequence table.
  const n = a2.length, m = b2.length, L: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a2[i] === b2[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const ops: { t: ' ' | '-' | '+'; line: string; ai: number; bi: number }[] = [];
  for (let k = 0; k < s; k++) ops.push({ t: ' ', line: A[k], ai: k, bi: k });
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a2[i] === b2[j]) { ops.push({ t: ' ', line: a2[i], ai: s + i, bi: s + j }); i++; j++; }
    // Removed lines before added ones, as in the usual unified diff.
    else if (i < n && (j >= m || L[i + 1][j] >= L[i][j + 1])) { ops.push({ t: '-', line: a2[i], ai: s + i, bi: s + j }); i++; }
    else { ops.push({ t: '+', line: b2[j], ai: s + i, bi: s + j }); j++; }
  }
  for (let k = 0; k < e; k++) ops.push({ t: ' ', line: A[A.length - e + k], ai: A.length - e + k, bi: B.length - e + k });
  // Hunks: changed lines with `context` lines around them.
  const changed = ops.map((o, k) => (o.t !== ' ' ? k : -1)).filter((k) => k >= 0);
  if (!changed.length) return `${head}\n(no change)`;
  const out = [head];
  let k = 0;
  while (k < changed.length) {
    let from = Math.max(0, changed[k] - context), to = Math.min(ops.length - 1, changed[k] + context);
    while (k + 1 < changed.length && changed[k + 1] - context <= to + 1) { k++; to = Math.min(ops.length - 1, changed[k] + context); }
    const part = ops.slice(from, to + 1);
    const aStart = part[0].ai + 1, bStart = part[0].bi + 1;
    const aLen = part.filter((o) => o.t !== '+').length, bLen = part.filter((o) => o.t !== '-').length;
    out.push(`@@ -${aLen ? aStart : aStart - 1},${aLen} +${bLen ? bStart : bStart - 1},${bLen} @@`, ...part.map((o) => o.t + o.line));
    k++;
  }
  return out.join('\n');
}
