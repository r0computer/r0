#!/bin/bash
# X3f: assembles the npm package @r0computer/sdk in dist/sdk from the built client (run after build.sh's bundles), packs
# it, and checks the tarball as a stranger would: installed offline in an empty folder, types checked, used in Node.
# The tarball goes next to the forks' (~/work/forks/packs). Nothing is published here: tools/npm-publish.sh does that, once per version.
# usage: scripts/sdk-package.sh [out dir for the tarball]
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=${1:-$HOME/work/forks/packs}; D=dist/sdk; T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
rm -rf $D; mkdir -p $D "$OUT"
cp packages/cli/sdk/{package.json,README.md,index.d.ts} LICENSE $D/
node scripts/bundle-node.mjs packages/cli/src/client.ts $D/node.mjs --all >/dev/null
cp dist/cli/r0-browser.mjs $D/browser.mjs   # the same bytes as the download in the key log
{ cat $D/node.mjs.LICENSES.txt; printf '\n\n'; cat dist/cli/r0-browser.mjs.LICENSES.txt; } > $D/THIRD-PARTY-LICENSES.txt; rm $D/node.mjs.LICENSES.txt
rm -f "$OUT"/r0computer-sdk-[0-9]*.tgz   # one tarball, the current version (npm-publish.sh wants exactly one)
TGZ=$(cd $D && npm pack -q --pack-destination "$OUT")
cat > "$T/package.json" <<< '{"type":"module","private":true}'
cat > "$T/use.ts" <<'X'
import { R0, R0Error, type Completion, type Receipt } from '@r0computer/sdk';
const r0 = new R0({ free: true, api: 'http://127.0.0.1:9' });
export async function ask(q: string): Promise<{ text: string; receipt?: Receipt }> {
  const res: Completion = await r0.chat.completions.create({ messages: [{ role: 'user', content: q }] });
  for await (const c of await r0.chat.completions.create({ messages: [], stream: true })) c.choices[0].delta.content;
  return { text: res.choices[0].message.content ?? '', receipt: res.r0.receipt };
}
// @ts-expect-error a wrong option is refused
new R0({ fre: true });
export const isR0 = (e: unknown) => e instanceof R0Error && e.type;
X
cat > "$T/use.mjs" <<'X'
import assert from 'node:assert/strict';
import { R0, R0Error } from '@r0computer/sdk';
assert.throws(() => new R0({}), R0Error);
await assert.rejects(new R0({ free: true, api: 'http://127.0.0.1:9' }).chat.completions.create({ messages: [{ role: 'user', content: 'x' }] }), (e) => e instanceof R0Error && e.type === 'r0_error');
X
(cd "$T" && npm install --offline --no-audit --no-fund -s "$OUT/$TGZ" && node use.mjs)
[ "$(ls "$T/node_modules" "$T/node_modules/@r0computer" | grep -vE ':$|^$|@r0computer|^sdk$' | wc -l)" = 0 ] || { echo "the package pulled in other packages" >&2; exit 1; }
for m in NodeNext:NodeNext Bundler:ESNext; do (cd "$T" && "$OLDPWD/node_modules/.bin/tsc" --noEmit --strict --target ES2022 --lib ES2022,DOM --types "" --moduleResolution "${m%:*}" --module "${m#*:}" use.ts); done
grep -qE "/home/|/Users/" $D/* && { echo "a local path is in the package" >&2; exit 1; }
echo "sdk package: $TGZ ($(du -k "$OUT/$TGZ" | cut -f1) KB)"
