// Third-party licence collection for files r0 ships (the web app bundle, the command line). For every npm package
// (or r0 fork) whose code ends up in the output: name, version, licence and its licence text. Licences outside
// MIT / Apache-2.0 / BSD / ISC / MPL-2.0 (and 0BSD) are reported as bad, so the build can refuse them.
import fs from 'node:fs';
import path from 'node:path';

const OK = /^(MIT|Apache-2\.0|BSD-2-Clause|BSD-3-Clause|0BSD|ISC|MPL-2\.0)$/;

/** inputs: absolute or root-relative module paths. Packages inside <root>/packages (r0's own code) are skipped. */
export function collectLicences(inputs, root, title) {
  const pkgs = new Map();
  for (const input of inputs) {
    const clean = input.replace(/^\0/, '').replace(/\?.*$/, '');
    if (!clean || clean.startsWith('virtual:') || !/[\\/]/.test(clean)) continue;
    const file = path.resolve(root, clean);
    if (!fs.existsSync(file)) continue; // virtual modules of the bundler
    let d = path.dirname(file);
    while (d !== path.dirname(d)) {
      const pj = path.join(d, 'package.json');
      if (fs.existsSync(pj)) {
        const j = JSON.parse(fs.readFileSync(pj, 'utf8'));
        if (j.name && j.version) {
          const real = fs.realpathSync(d);
          // r0's own code (repo root and its workspaces) is not third-party
          if (real !== fs.realpathSync(root) && !real.startsWith(fs.realpathSync(path.join(root, 'packages')))) pkgs.set(real, j);
          break;
        }
      }
      d = path.dirname(d);
    }
  }
  const out = [], bad = [], noFile = [];
  for (const [d, j] of [...pkgs].sort((a, b) => a[1].name.localeCompare(b[1].name))) {
    const lf = fs.readdirSync(d).find((f) => /^(licen[cs]e|copying)(\.(md|txt))?$/i.test(f));
    const lic = typeof j.license === 'string' ? j.license : j.license?.type ?? '';
    if (!lic.replace(/[()]/g, '').split(/\s+OR\s+/).some((x) => OK.test(x.trim()))) bad.push(`${j.name}@${j.version} (${lic || 'no licence field'})`);
    let text = lf ? fs.readFileSync(path.join(d, lf), 'utf8').trim() : '';
    if (!text) {
      const rd = fs.readdirSync(d).find((f) => /^readme(\.md)?$/i.test(f));
      const m = rd && fs.readFileSync(path.join(d, rd), 'utf8').match(/^#+\s*licen[cs]e\b[^\n]*\n([\s\S]*?)(?=^#+\s|$(?![\s\S]))/im);
      text = `[The package has no LICENSE file; its package.json declares ${lic}.${m ? ' Licence section of its README:' : ''}]` + (m ? '\n\n' + m[1].trim() : '');
      noFile.push(`${j.name}@${j.version}`);
    }
    const notice = fs.readdirSync(d).find((f) => /^(notice|thirdpartynotices)(\.(md|txt))?$/i.test(f));
    if (notice) text += '\n\n' + fs.readFileSync(path.join(d, notice), 'utf8').trim();
    out.push(`${'='.repeat(78)}\n${j.name} ${j.version} (${lic})\n${'='.repeat(78)}\n${text}\n`);
  }
  return { count: pkgs.size, bad, noFile, text: `${title} (${pkgs.size} packages)\n\n` + out.join('\n') };
}
