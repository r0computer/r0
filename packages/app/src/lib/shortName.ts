// APP-look correction 1 (owner, 29 December): on the line, in the top bar, the small line, the model list and the
// credits the model shows by its short name, without size and quantisation ("Qwen 3.6", "Kimi K3.1 Pro"). Where two
// different models of the list would get the same short name, each gets back the one word that tells them apart (the
// first left-out word the other does not have), again until they differ. The full name stays on the model's own
// page, the receipt and the check sheet.

/** Words a short name leaves out: sizes (35B, 2.4T), active parameters (A3B), number formats (FP8, BF16, AWQ),
 *  "Instruct", "it" and four-digit release tags (2507, 1214). */
const DROP = [/^\d+(\.\d+)?[BTM]$/i, /^A\d+(\.\d+)?[BM]$/i, /^(FP|BF|INT|NVFP|MXFP)\d+$/i, /^(AWQ|GPTQ|GGUF|MLX|W\d+A\d+)$/i, /^(Instruct|it)$/i, /^\d{4}$/];
const dropped = (w: string, i: number) => i > 0 && DROP.some((r) => r.test(w));

/** Short names for a list of model names (the same full name twice is the same model and gets one short name). */
export function shortNames(names: string[]): Map<string, string> {
  const items = [...new Set(names.filter(Boolean))].map((n) => { const t = n.trim().split(/\s+/); return { n, t, keep: t.map((w, i) => !dropped(w, i)) }; });
  const short = (x: (typeof items)[number]) => x.t.filter((_, i) => x.keep[i]).join(' ');
  for (let round = 0; round < 8; round++) {
    const by = new Map<string, typeof items>();
    for (const x of items) by.set(short(x), [...(by.get(short(x)) ?? []), x]);
    let changed = false;
    for (const group of by.values()) {
      if (group.length < 2) continue;
      for (const x of group) {
        const others = group.filter((o) => o !== x);
        const tells = (w: string, k: number) => !x.keep[k] && !others.every((o) => o.t.includes(w));
        let i = x.t.findIndex((w, k) => tells(w, k) && !/^(Instruct|it)$/i.test(w)); // a size or a date says more
        if (i < 0) i = x.t.findIndex(tells);
        if (i >= 0) { x.keep[i] = true; changed = true; }
      }
    }
    if (!changed) break;
  }
  return new Map(items.map((x) => [x.n, short(x)]));
}

let cache: { key: string; map: Map<string, string> } | undefined;
/** The short name of `name` among all model names the app lists now (Verified and Shielded). */
export function shortName(name: string, all: string[]): string {
  const key = all.join('\n');
  if (cache?.key !== key) cache = { key, map: shortNames(all) };
  return cache.map.get(name) ?? shortNames([name]).get(name) ?? name;
}
