// Small syntax highlighter: splits code into tokens (keyword, string, comment, number, plain). Returns data, not HTML.
// Covers the languages models write most; anything else falls back to a generic C-like mode.

export type Tok = { k: '' | 'kw' | 'str' | 'com' | 'num' | 'fn'; v: string };

const KW: Record<string, string> = {
  js: 'async await break case catch class const continue debugger default delete do else export extends false finally for from function if import in instanceof let new null of return static super switch this throw true try typeof undefined var void while with yield',
  ts: 'abstract any as async await boolean break case catch class const continue declare default delete do else enum export extends false finally for from function if implements import in infer instanceof interface keyof let namespace never new null number of private protected public readonly return satisfies static string super switch symbol this throw true try type typeof undefined unknown var void while yield',
  py: 'False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda match case nonlocal not or pass raise return self try while with yield print',
  rs: 'as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while',
  go: 'break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var nil true false',
  sol: 'contract interface library function modifier event emit struct enum mapping address bool string bytes bytes32 uint uint256 int int256 public private internal external view pure payable returns return if else for while require revert assert memory storage calldata constructor override virtual immutable constant true false new delete using pragma import is',
  sh: 'if then else elif fi for while do done case esac function in return export local echo exit set unset source cd sudo',
  sql: 'select from where and or not insert into values update set delete create table drop alter join left right inner outer on group by order having limit offset as distinct union all null is in like between case when then else end primary key foreign references index',
  c: 'auto break case char const continue default do double else enum extern float for goto if inline int long register return short signed sizeof static struct switch typedef union unsigned void volatile while bool true false nullptr class public private protected namespace template typename using virtual new delete this throw try catch std',
  java: 'abstract boolean break byte case catch char class const continue default do double else enum extends final finally float for if implements import instanceof int interface long new null package private protected public return short static super switch this throw throws true false try void while var',
  json: 'true false null',
};
const ALIAS: Record<string, string> = {
  javascript: 'js', jsx: 'js', mjs: 'js', typescript: 'ts', tsx: 'ts', python: 'py', rust: 'rs', golang: 'go', solidity: 'sol',
  bash: 'sh', shell: 'sh', zsh: 'sh', console: 'sh', cpp: 'c', 'c++': 'c', h: 'c', hpp: 'c', cs: 'java', csharp: 'java', kotlin: 'java', kt: 'java',
  swift: 'rs', postgres: 'sql', postgresql: 'sql', mysql: 'sql', sqlite: 'sql', yaml: 'sh', yml: 'sh', toml: 'sh', dockerfile: 'sh', jsonc: 'json',
};
const HASH_COMMENT = new Set(['py', 'sh']);
const DASH_COMMENT = new Set(['sql']);
const CASE_INSENSITIVE = new Set(['sql']);

export function langOf(lang: string): string | undefined {
  const l = lang.toLowerCase();
  return KW[l] ? l : ALIAS[l];
}

const cache = new Map<string, Set<string>>();
function kwset(lang: string): Set<string> {
  let s = cache.get(lang);
  if (!s) { s = new Set(KW[lang].split(' ').map((w) => (CASE_INSENSITIVE.has(lang) ? w.toLowerCase() : w))); cache.set(lang, s); }
  return s;
}

/** Tokenizes code. Unknown languages get strings, numbers and C-style comments only (no keywords). */
export function highlight(code: string, lang: string): Tok[] {
  const L = langOf(lang);
  if (code.length > 200_000) return [{ k: '', v: code }]; // keep huge outputs cheap
  const kws = L ? kwset(L) : new Set<string>();
  const hash = L ? HASH_COMMENT.has(L) : false;
  const dash = L ? DASH_COMMENT.has(L) : false;
  const ci = L ? CASE_INSENSITIVE.has(L) : false;
  const out: Tok[] = [];
  const push = (k: Tok['k'], v: string) => { const last = out[out.length - 1]; if (last && last.k === k) last.v += v; else out.push({ k, v }); };
  let i = 0;
  const n = code.length;
  while (i < n) {
    const c = code[i];
    const two = code.slice(i, i + 2);
    if ((two === '//' && !hash && L !== 'json') || (hash && c === '#' && (i === 0 || code[i - 1] !== '$')) || (dash && two === '--')) {
      const e = code.indexOf('\n', i); const end = e < 0 ? n : e;
      push('com', code.slice(i, end)); i = end; continue;
    }
    if (two === '/*' && !hash) { const e = code.indexOf('*/', i + 2); const end = e < 0 ? n : e + 2; push('com', code.slice(i, end)); i = end; continue; }
    if (L === 'py' && (code.startsWith('"""', i) || code.startsWith("'''", i))) { const q = code.slice(i, i + 3); const e = code.indexOf(q, i + 3); const end = e < 0 ? n : e + 3; push('str', code.slice(i, end)); i = end; continue; }
    if (c === '"' || c === "'" || (c === '`' && (L === 'js' || L === 'ts' || L === 'go' || !L))) {
      let j = i + 1;
      while (j < n && code[j] !== c) { if (code[j] === '\\') j++; else if (code[j] === '\n' && c !== '`') break; j++; }
      push('str', code.slice(i, Math.min(n, j + 1))); i = Math.min(n, j + 1); continue;
    }
    if (/[0-9]/.test(c) && (i === 0 || !/[\w$]/.test(code[i - 1]))) {
      const m = code.slice(i).match(/^(0x[0-9a-fA-F_]+|0b[01_]+|\d[\d_]*(\.\d+)?([eE][+-]?\d+)?)[a-zA-Z]*/)!;
      push('num', m[0]); i += m[0].length; continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      const m = code.slice(i).match(/^[A-Za-z_$][\w$]*/)!;
      const w = m[0];
      if (kws.has(ci ? w.toLowerCase() : w)) push('kw', w);
      else if (L && code[i + w.length] === '(') push('fn', w);
      else push('', w);
      i += w.length; continue;
    }
    push('', c); i++;
  }
  return out;
}
