// Item 141 (review 142): what else runs inside the enclave. The measured app configuration (dstack app_compose) holds
// the compose file started at boot, the operator-settable variables (allowed_envs) and scripts run before it. This
// audit reads only that measured configuration (its hash is checked against the quote first) and says three things:
//  1. whether every container started at boot is pinned by digest, with no variable the operator may set able to change
//     its image (else a warning; so are build contexts, extends, includes, merge keys and layouts this reader cannot
//     follow, an init script that can write the compose file, and a runner other than docker-compose);
//  2. whether anything can change the containers after boot: a container with the Docker socket or privileged mode can
//     replace or start containers, and a boot script that sets image variables decides images itself. r0 cannot see
//     what runs later, so the check is then shown as not verifiable (never as passed), with the reasons;
//  3. which containers have powerful access, and the outside addresses named in their settings (fixed, or chosen by
//     the operator through a variable).
// It cannot see inside a pinned image, nor the compose files a deploy manager starts later (those appear only as a
// commit and file hash in the attested deploy log). A line-based reader, linear time, no YAML library.
import type { Check } from './types.ts';

export interface ComposeService {
  name: string;
  image?: string;
  resolved?: string;
  pinned: boolean;
  swappableBy: string[];
  /** Why the image is not fixed by the file (build context, extends, merge key, unreadable layout). */
  notFixed?: string;
  access: string[];
  /** Can replace or start other containers (Docker socket, privileged). */
  controlsOthers: boolean;
  /** Has an env_file, or mounts the enclave's decrypted settings: some of its settings are not in the measured file. */
  readsHiddenEnv?: boolean;
  /** Image-update settings on a container that controls others (names of variables). */
  updater: string[];
  /** Item 143: who can push updates, read from the settings of a container that controls others. */
  updates?: Updates;
  egress: string[];
  /** Outside addresses the operator chooses (variable names). */
  egressVars: string[];
}

export interface Updates {
  /** Image signer identities (or patterns) the container accepts, and their issuers. */
  signers: string[];
  issuers: string[];
  /** Image repositories it pulls updates from. */
  repos: string[];
  /** Update channel or tag it follows. */
  channel?: string;
  /** Update settings the operator may set (allowed_envs), by name. */
  operatorSet: string[];
  /** Signing keys named (KEY=value), Docker content trust. */
  keys: string[];
  /** Settings that look like they turn signature checks off. */
  disabled: string[];
  /** Settings naming env files read at run time (values r0 cannot see). */
  envFiles: string[];
}

/** KEY=value or KEY: value settings under a service's `environment:` (list or map), values unquoted (a matching pair
 *  only), block scalars read from the next line. Comments are already removed by composeServices. */
export function envValues(lines: string[]): Map<string, string> {
  const out = new Map<string, string>();
  const nonBlank = lines.filter((l) => l.trim());
  const child = Math.min(...nonBlank.map(indentOf), 1e9);
  let inEnv = false, pending = '';
  for (const full of lines) {
    if (!full.trim()) continue;
    const raw = full.slice(0, 4096), ind = indentOf(raw);
    if (ind <= child) { inEnv = /^\s*["']?environment["']?\s*:\s*$/.test(raw); pending = ''; continue; }
    if (!inEnv) continue;
    if (pending) { out.set(pending, raw.trim()); pending = ''; continue; }
    const m = /^\s*(?:-\s*)?(["']?)([A-Za-z_][A-Za-z0-9_]*)\s*(?:=|:(?:\s|$))\s*(.*?)\s*$/.exec(raw);
    if (!m || !/[A-Z]/.test(m[2]) || m[2] !== m[2].toUpperCase()) continue;
    let v = m[3];
    if (m[1] && v.endsWith(m[1])) v = v.slice(0, -1); // "- 'KEY=value'"
    const q = /^(["'])(.*)\1$/.exec(v);
    if (q) v = q[2];
    if (/^[>|][-+]?$/.test(v)) { pending = m[2]; continue; }
    out.set(m[2], v);
  }
  return out;
}

const UPDATE_KEY = /IMAGE|REPO|REGISTRY|CHANNEL|TAG|UPDATE|SIGN|COSIGN|VERIF|TRUST|PUBKEY|PUBLIC_KEY|ENV_FILE/;

/** Signer, issuer, repositories and channel named in the settings of a container that can replace others. These are
 *  settings as written; whether the image enforces them is not something r0 can see. */
export function updateFacts(env: Map<string, string>, allowed: Set<string>): Updates {
  const u: Updates = { signers: [], issuers: [], repos: [], operatorSet: [], keys: [], disabled: [], envFiles: [] };
  for (const [k, raw] of env) {
    const r = resolveVars(raw);
    const val = r.value ? clip(r.value, 100) : '(empty)';
    if (/(COSIGN|SIGN(ER|ING)?|CERT(IFICATE)?)_(CERTIFICATE_)?(IDENTITY|SUBJECT)|(COSIGN|SIGNER|SIGNING)_EMAIL|IDENTITY_REGEXP?$/.test(k)) u.signers.push(/REGEXP?$/.test(k) ? `re:${val}` : val);
    else if (/(COSIGN|OIDC|CERT(IFICATE)?)_?(OIDC_)?ISSUER/.test(k)) u.issuers.push(val);
    else if (/COSIGN_(PUBLIC_)?KEY$|_PUBKEY$|SIGN(ING|ER)?_PUBLIC_KEY$|TRUSTED_KEYS?$/.test(k)) u.keys.push(`${k}=${clip(val, 40)}`);
    else if (/^DOCKER_CONTENT_TRUST$/.test(k) && /^(1|true)$/i.test(r.value)) u.keys.push('Docker content trust');
    else if (/IMAGE_REPO|_REPOSITORY$|_REGISTRY$/.test(k) && !/USER|TOKEN|PASS|GIT/.test(k)) u.repos.push(val);
    else if (/_IMAGE$/.test(k) && r.value && !/@sha256:[0-9a-f]{64}$/.test(r.value)) u.repos.push(val);
    else if (/(^|_)(CHANNEL|RELEASE_TAG|UPDATE_TAG|IMAGE_TAG)$/.test(k)) u.channel = val;
    if (/(SKIP|NO|DISABLE)_?.*(VERIF|SIGNATURE|COSIGN)|INSECURE|ALLOW_UNSIGNED/.test(k) && !/^(0|false|no|)$/i.test(r.value)) u.disabled.push(k);
    if (/(VERIFY|VERIFICATION|SIGNATURE_CHECK|COSIGN_VERIFY)$/.test(k) && /^(0|false|no|off)$/i.test(r.value)) u.disabled.push(k);
    if (/ENV_FILE$/.test(k)) u.envFiles.push(k);
    if (UPDATE_KEY.test(k) && !/USER|TOKEN|PASS|SECRET/.test(k)) u.operatorSet.push(...r.vars.filter((v) => allowed.has(v)));
  }
  u.operatorSet = [...new Set(u.operatorSet)];
  return u;
}

export interface AppConfig { docker_compose_file?: string; allowed_envs?: unknown; pre_launch_script?: unknown; init_script?: unknown; runner?: unknown }

const clip = (s: string, n = 60) => (s.length > n ? s.slice(0, n) + '…' : s);
const LOCAL = /^(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|::1|\[::1\]|[a-z0-9_-]+)$/i;
const URL_RE = /\b([a-z][a-z0-9+.-]{1,15}):\/\/(?:[^\s/@"'`]+@)?(\[[0-9a-f:]+\]|[a-z0-9.-]+|\$\{?[A-Za-z_][A-Za-z0-9_]*)/gi;

/** Removes a # comment that is outside quotes. */
function stripComment(line: string): string {
  let q = '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === q) q = ''; continue; }
    if (c === '"' || c === "'") q = c;
    else if (c === '#' && (i === 0 || line[i - 1] === ' ' || line[i - 1] === '\t')) return line.slice(0, i);
  }
  return line;
}
const indentOf = (l: string) => /^[ \t]*/.exec(l)![0].length;
const unquote = (s: string) => s.trim().replace(/^(["'])(.*)\1$/, '$2');

/** Services of a compose file: keys one level under `services:`, each with its lines. A service key the reader cannot
 *  follow (flow mapping, alias) is returned with `unreadable`. Top-level keys are returned too. */
export function composeServices(yaml: string): { name: string; body: string; lines: string[]; unreadable?: string }[] & { top?: string[] } {
  const lines = yaml.replace(/\r\n?/g, '\n').split('\n').map(stripComment);
  const out: { name: string; body: string; lines: string[]; unreadable?: string }[] & { top?: string[] } = [];
  out.top = [];
  let inServices = false, indent = -1, cur: { name: string; lines: string[]; unreadable?: string } | undefined;
  const flush = () => { if (cur) out.push({ name: cur.name, lines: cur.lines, body: cur.lines.join('\n'), unreadable: cur.unreadable }); cur = undefined; };
  for (const line of lines) {
    if (!line.trim()) { cur?.lines.push(line); continue; }
    if (indentOf(line) === 0) {
      flush();
      // (?=(x+))\1 takes the whole name and never gives a part back, so a line of blanks costs one pass (U-ticks).
      const k = /^["']?(?=([^"':]+))\1["']?\s*:/.exec(line);
      inServices = !!k && k[1].trim() === 'services';
      if (k) out.top!.push(k[1].trim());
      if (inServices && /:\s*\S/.test(line) && !/:\s*(&\S+\s*)?$/.test(line)) out.push({ name: '(services)', body: line, lines: [line], unreadable: 'services written on one line' });
      indent = -1;
      continue;
    }
    if (!inServices) continue;
    const ind = indentOf(line);
    if (indent < 0 || ind === indent) {
      const m = /^[ \t]+(?![ \t])(["']?)(?=([^"':]*))\2\1\s*:(.*)$/.exec(line);
      if (m) {
        flush();
        indent = ind;
        cur = { name: clip(m[2].trim()), lines: [] };
        const rest = m[3].trim();
        if (rest && !/^(&\S+|!\S+)$/.test(rest)) cur.unreadable = /^\{/.test(rest) ? 'service written on one line' : `service given as "${clip(rest, 30)}"`;
        continue;
      }
    }
    if (cur && ind > indent) cur.lines.push(line);
  }
  flush();
  return out;
}

/** Variables in a value (nested defaults included) and the value with none of them set. */
export function resolveVars(v: string): { value: string; vars: string[]; unset: string[] } {
  const vars = [...new Set([...v.matchAll(/\$\{?([A-Za-z_][A-Za-z0-9_]*)/g)].filter((m) => v[m.index! - 1] !== '$').map((m) => m[1]))];
  const unset: string[] = [];
  let value = v.replace(/\$\$/g, '\u0000');
  for (let i = 0; i < 20; i++) {
    const next = value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?:(:?[-?+])([^${}]*))?\}/g, (_m, name, op, def) => {
      if (op === ':-' || op === '-') return def ?? '';
      unset.push(name);
      return '';
    });
    if (next === value) break;
    value = next;
  }
  value = value.replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, (_m, name) => { unset.push(name); return ''; }).replace(/\u0000/g, '$');
  return { value, vars, unset: [...new Set(unset)] };
}

const CAPS = /\b(?:CAP_)?(SYS_ADMIN|SYS_PTRACE|SYS_MODULE|SYS_RAWIO|NET_ADMIN|DAC_READ_SEARCH|DAC_OVERRIDE|BPF|PERFMON|ALL)\b/;

function serviceAccess(lines: string[], childIndent: number): { access: string[]; controls: boolean } {
  const acc = new Set<string>();
  let controls = false, section = '';
  for (const raw of lines) {
    const ind = indentOf(raw), l = raw.trim();
    if (!l) continue;
    if (ind === childIndent) { const k = /^([A-Za-z_]+)\s*:\s*(.*)$/.exec(l); section = k?.[1] ?? ''; const v = unquote(k?.[2] ?? '').toLowerCase();
      if (section === 'privileged' && v === 'true') { acc.add('privileged mode'); controls = true; }
      if ((section === 'network_mode' || section === 'pid' || section === 'ipc' || section === 'uts' || section === 'userns_mode' || section === 'cgroup') && v === 'host') acc.add(`the host ${section === 'network_mode' ? 'network' : section === 'pid' ? 'process list' : section.replace('_mode', '') + ' namespace'}`);
      if ((section === 'network_mode' || section === 'pid' || section === 'ipc') && /^(service|container):/.test(v)) acc.add("another container's namespaces");
      if (section === 'volumes_from' && v) acc.add("another container's volumes");
      if (section === 'cap_add' && CAPS.test(v.toUpperCase())) acc.add('extra kernel capabilities');
      if (section === 'security_opt' && /unconfined|disable/.test(v)) acc.add('no seccomp or AppArmor confinement');
    }
    const v = l.replace(/^-\s*/, '');
    const val = unquote(v.replace(/^(source|target|device)\s*:\s*/, ''));
    if (section === 'volumes' || section === 'devices') {
      const src = val.split(':')[0];
      if (/docker\.sock$/.test(src)) { acc.add('the Docker socket (can replace or start containers)'); controls = true; }
      else if (src === '/') acc.add('the whole guest filesystem');
      else if (/^\/var\/run\/dstack\.sock$|^\/var\/run\/tappd\.sock$/.test(src)) acc.add("the enclave's attestation and key agent");
      else if (/^\/dstack(\/|$)/.test(src)) acc.add(/decrypted-env|appkeys/.test(src) ? "the enclave's decrypted settings and keys" : "the enclave's configuration directory");
      else if (/^\/(var\/)?run\/?$/.test(src)) acc.add('the runtime sockets');
      else if (/^\/var\/lib\/docker(\/containers)?\/?$|^\/var\/log\b/.test(src)) acc.add('the container logs');
      else if (/^\/(proc|sys)(\/|$)/.test(src)) acc.add('kernel interfaces (/proc, /sys)');
      else if (/^\/dev(\/|$)/.test(src)) acc.add('raw devices');
    }
    if (section === 'cap_add' && ind > childIndent && CAPS.test(v.toUpperCase())) acc.add('extra kernel capabilities');
    if (section === 'security_opt' && ind > childIndent && /unconfined|disable/.test(v)) acc.add('no seccomp or AppArmor confinement');
    if (section === 'volumes_from' && ind > childIndent) acc.add("another container's volumes");
  }
  return { access: [...acc], controls };
}

function addresses(text: string, allowed: Set<string>): { hosts: string[]; vars: string[] } {
  const hosts = new Set<string>(), vars = new Set<string>();
  for (const raw of text.split('\n')) {
    const line = raw.trim().slice(0, 4096);
    if (!line) continue;
    if (/IDENTITY|REGEXP|COSIGN|ISSUER|^[\w.-]*:[ \t]*["']?https?:\/\/\S*\.\*/i.test(line)) continue; // signer identities and patterns, not destinations
    for (const m of line.matchAll(URL_RE)) {
      const h = m[2];
      if (h.startsWith('$')) { const n = h.replace(/^\$\{?/, ''); if (allowed.has(n)) vars.add(n); continue; }
      if (!LOCAL.test(h.toLowerCase())) hosts.add(clip(h.toLowerCase(), 80));
    }
    const kv = /\b([A-Z0-9_]*(?:URL|ENDPOINT|WEBHOOK|HOST|ADDR|SERVER)[A-Z0-9_]*)\s*[=:]\s*["']?\$\{?([A-Za-z_][A-Za-z0-9_]*)/.exec(line);
    if (kv && allowed.has(kv[2])) vars.add(kv[2]);
    for (const m of line.matchAll(/\$\{?([A-Za-z_][A-Za-z0-9_]*)/g)) if (allowed.has(m[1]) && /URL|ENDPOINT|WEBHOOK|HOST|ADDR|SERVER/i.test(m[1])) vars.add(m[1]);
  }
  return { hosts: [...hosts], vars: [...vars] };
}

export function auditCompose(yaml: string, allowedEnvs: string[] = []): ComposeService[] & { include?: boolean } {
  const allowed = new Set(allowedEnvs.map((x) => String(x).split(':')[0].trim()).filter(Boolean));
  const svcs = composeServices(yaml.slice(0, 2_000_000));
  const out: ComposeService[] & { include?: boolean } = [];
  out.include = (svcs.top ?? []).includes('include');
  for (const s of svcs) {
    const childIndent = Math.min(...s.lines.filter((l) => l.trim()).map(indentOf), 1e9);
    const direct = (key: string) => s.lines.find((l) => indentOf(l) === childIndent && new RegExp(`^["']?${key}["']?\\s*:`).test(l.trim()));
    const imLine = direct('image');
    let image = imLine ? unquote(imLine.trim().replace(/^["']?image["']?\s*:\s*/, '')) : undefined;
    if (imLine && (image === '' || /^[>|]/.test(image ?? ''))) {
      const i = s.lines.indexOf(imLine);
      image = s.lines.slice(i + 1).find((l) => l.trim())?.trim().replace(/^["']|["']$/g, '');
    }
    let notFixed = s.unreadable;
    if (!notFixed && direct('build')) notFixed = 'built from a build context';
    if (!notFixed && direct('extends')) notFixed = 'extends another service';
    if (!notFixed && s.lines.some((l) => /^\s*<<\s*:/.test(l))) notFixed = 'takes settings from a YAML merge key';
    if (!notFixed && !image) notFixed = 'no image in the file';
    let resolved: string | undefined, pinned = false, swappableBy: string[] = [];
    if (image) {
      const r = resolveVars(image);
      resolved = r.value;
      swappableBy = [...new Set(r.vars.filter((v) => allowed.has(v)).concat(r.unset))];
      pinned = /@sha256:[0-9a-f]{64}$/.test(resolved);
    }
    const { access, controls } = serviceAccess(s.lines, childIndent);
    const env = s.body;
    const updater = controls ? [...new Set([...env.matchAll(/\b([A-Z0-9_]*(?:IMAGE|IMAGE_REPO|CHANNEL|COSIGN)[A-Z0-9_]*)\s*[=:]/g)].map((m) => m[1]))].slice(0, 6) : [];
    const a = addresses(env, allowed);
    const updates = controls ? updateFacts(envValues(s.lines), allowed) : undefined;
    const readsHiddenEnv = !!direct('env_file') || access.includes("the enclave's decrypted settings and keys");
    out.push({ updates, readsHiddenEnv, name: s.name, image: image && clip(image, 120), resolved: resolved && clip(resolved, 120), pinned, swappableBy, notFixed, access, controlsOthers: controls, updater, egress: a.hosts, egressVars: a.vars });
  }
  return out;
}

/** Reads the measured app configuration: the compose audit plus what runs around it. */
export function auditAppConfig(c: AppConfig): { services: ReturnType<typeof auditCompose>; runner?: string; initScript: boolean; bootScriptVars: string[]; bootScriptHosts: string[] } | undefined {
  if (typeof c.docker_compose_file !== 'string') return undefined;
  const allowedEnvs = Array.isArray(c.allowed_envs) ? c.allowed_envs.filter((x): x is string => typeof x === 'string') : [];
  const services = auditCompose(c.docker_compose_file, allowedEnvs);
  const imageVars = new Set(services.flatMap((s) => (s.image ? resolveVars(s.image).vars : [])));
  const script = typeof c.pre_launch_script === 'string' ? c.pre_launch_script.slice(0, 200_000) : '';
  const bootScriptVars = [...imageVars].filter((v) => new RegExp(`\\b${v}\\b`).test(script));
  if (script && /docker-compose\.ya?ml|\/dstack\/\.env\b|docker\s+(?:run|pull|load|tag)\b/.test(script)) bootScriptVars.push('(the compose file or images)');
  const allowed = new Set(allowedEnvs.map((x) => x.split(':')[0].trim()));
  return { services, runner: typeof c.runner === 'string' ? c.runner : undefined, initScript: typeof c.init_script === 'string' && !!c.init_script.trim(), bootScriptVars, bootScriptHosts: addresses(script, allowed).hosts };
}

/** "compose-manager-launcher takes updates from a/b signed by <id> (issuer …), channel latest, which the operator may set
 *  (LAUNCHER_CHANNEL)", or "otelcol names no image signer". */
export function updatesLine(s: ComposeService): string {
  const u = s.updates;
  const extra: string[] = [];
  if (u?.disabled.length) extra.push(`settings that may turn signature checks off: ${u.disabled.slice(0, 3).join(', ')}`);
  if (u?.envFiles.length || s.readsHiddenEnv) extra.push(`it also reads settings from files r0 cannot see${u?.envFiles.length ? ` (${u.envFiles.slice(0, 2).join(', ')})` : ''}`);
  if (u?.operatorSet.length) extra.push(`the operator may set ${u.operatorSet.slice(0, 4).join(', ')}`);
  const tail = extra.length ? `; ${extra.join('; ')}` : '';
  if (!u || (!u.signers.length && !u.keys.length && !u.repos.length && !u.channel)) return `${s.name} names no image signer in its measured settings, so any check it makes is inside its image${tail}`;
  const who = (x: string) => (x.startsWith('re:') ? `an identity matching the pattern ${x.slice(3)}` : x);
  const notes = [...(u.signers.some((x) => x.startsWith('re:') && !x.startsWith('re:^')) ? ['pattern not anchored'] : []), ...(u.issuers.length ? [`issuer ${u.issuers[0]}`] : ['no issuer named'])];
  const parts = [`${s.name}'s measured settings name updates`];
  if (u.repos.length) parts.push(`from ${u.repos.slice(0, 3).join(', ')}`);
  if (u.signers.length) parts.push(`signed by ${u.signers.slice(0, 2).map(who).join(' or ')} (${notes.join('; ')})`);
  else if (u.keys.length) parts.push(`checked against ${u.keys.slice(0, 2).join(', ')}`);
  else parts.push('with no image signer named');
  if (u.channel) parts.push(`on channel ${u.channel}`);
  return `${parts.join(' ')}; whether the image enforces this is not checked${tail}`;
}

export const COMPOSE_LABEL = 'Containers next to the model: pinned at boot, and who can change them';

/** pass: every boot container pinned and nothing can change them later; warn: a concrete gap at boot; skip (not
 *  verifiable): pinned at boot, but a container or the boot script can change what runs, which r0 cannot see. */
export function composeAuditCheck(a: ReturnType<typeof auditAppConfig> | ComposeService[] | undefined, by = 'your browser'): Check {
  const base = { id: 'containers', label: COMPOSE_LABEL, by };
  const cfg = Array.isArray(a) ? { services: a as ReturnType<typeof auditCompose>, runner: undefined, initScript: false, bootScriptVars: [], bootScriptHosts: [] } : a;
  if (!cfg) return { ...base, status: 'skip', detail: 'the attested configuration could not be read' };
  const svcs = cfg.services;
  if (!svcs.length) return { ...base, status: 'skip', detail: 'the attested configuration names no containers' };
  const problems: string[] = [];
  if (cfg.runner && cfg.runner !== 'docker-compose') problems.push(`runner "${clip(cfg.runner, 30)}" does not use the compose file`);
  if (cfg.initScript) problems.push('an init script runs before the compose file is written');
  if ((svcs as any).include) problems.push('the compose file includes other files');
  for (const s of svcs) {
    if (s.notFixed) problems.push(`${s.name}: ${s.notFixed}`);
    else if (s.swappableBy.length) problems.push(`${s.name}: image can be changed through ${s.swappableBy.slice(0, 3).join(', ')}`);
    else if (!s.pinned) problems.push(`${s.name}: image ${s.resolved || s.image} is not pinned by digest`);
  }
  const later: string[] = [];
  const ctl = svcs.filter((s) => s.controlsOthers);
  if (ctl.length) later.push(`${ctl.map((s) => s.name).slice(0, 4).join(', ')} can replace or start containers (${ctl.slice(0, 4).map(updatesLine).join('; ')})`);
  if (cfg.bootScriptVars.length) later.push(`the boot script sets ${cfg.bootScriptVars.slice(0, 4).join(', ')}`);
  const notes = svcs.filter((s) => s.access.length || s.egress.length || s.egressVars.length).map((s) => {
    const parts: string[] = [];
    if (s.access.length) parts.push(`can reach ${s.access.join(', ')}`);
    if (s.egress.length) parts.push(`names ${s.egress.slice(0, 3).join(', ')}${s.egress.length > 3 ? ` +${s.egress.length - 3}` : ''}`);
    if (s.egressVars.length) parts.push(`sends to an address the operator sets (${s.egressVars.slice(0, 2).join(', ')})`);
    return `${s.name} ${parts.join('; ')}`;
  });
  if (cfg.bootScriptHosts.length) notes.push(`boot script names ${cfg.bootScriptHosts.slice(0, 3).join(', ')}`);
  const pinnedCount = svcs.filter((s) => !s.notFixed && s.pinned && !s.swappableBy.length).length;
  const facts = notes.length ? `; next to the model: ${notes.slice(0, 5).join('; ')}${notes.length > 5 ? `; +${notes.length - 5} more` : ''}` : '';
  const cap = (d: string) => (d.length > 1500 ? d.slice(0, 1500) + '…' : d);
  if (problems.length) return { ...base, status: 'warn', detail: cap(`${problems.slice(0, 3).join('; ')}${problems.length > 3 ? ` +${problems.length - 3}` : ''}${later.length ? `; also ${later.join('; ')}` : ''}${facts}`) };
  if (later.length) return { ...base, status: 'skip', detail: cap(`not verifiable after boot: ${svcs.length} containers pinned by digest at boot, but ${later.join('; and ')}, so what runs later is not attested${facts}; r0 does not inspect what a pinned image does`) };
  return { ...base, status: 'pass', detail: cap(`${pinnedCount} containers, all pinned by digest, and none can replace the others${facts}; r0 does not inspect what a pinned image does`) };
}
